import assert from "node:assert/strict";
import test from "node:test";
import { getViewerWheelAction } from "../packages/viewer/src/utils/viewerWheel.ts";
import { loadModule } from "./load-module.mjs";

test("tile bounds include exact right edges, cap padding and retain a partial final bin", async () => {
  const { waveformLevel, waveformTileRange, waveformKey } = await loadModule(
    "packages/viewer/src/lib/waveform-renderer.ts",
    { "pixi.js": {} },
  );
  const metadata = { sampleRate: 1024, numWaveformTileBins: 512, numSamples: 4097 };
  const range = (start, end, padding) => waveformTileRange(metadata, 1, start, end, padding);
  assert.deepEqual(range(0, 1), { firstTileIdx: 0, lastTileIdx: 2 });
  assert.deepEqual(range(1, 2, 0), { firstTileIdx: 1, lastTileIdx: 2 });
  assert.deepEqual(range(2, 4), { firstTileIdx: 1, lastTileIdx: 4 });
  assert.deepEqual(range(5, 10, 0), { firstTileIdx: 5, lastTileIdx: 4 });
  assert.equal(waveformLevel(48000, 5999, 2), 3);
  assert.equal(waveformLevel(48000, 6000, 2), 0);
  assert.notEqual(waveformKey("0_1", 1, 2, 3), waveformKey("0_1", 2, 2, 3));
});

test("wheel axes, direction and zoom factors follow host modifiers", () => {
  const wheel = (patch, apple = false) =>
    getViewerWheelAction(
      { deltaX: 0, deltaY: 100, shiftKey: false, altKey: false, ctrlKey: false, ...patch },
      apple,
    );
  assert.equal(wheel({}), undefined);
  assert.deepEqual(wheel({ shiftKey: true }), { kind: "timePan", pixels: 50 });
  const shiftedX = { shiftKey: true, deltaX: 100, deltaY: 0 };
  assert.deepEqual(wheel(shiftedX, true), { kind: "timePan", pixels: 50 });
  assert.deepEqual(wheel({ ...shiftedX, deltaX: -100 }, true), { kind: "timePan", pixels: -50 });
  assert.equal(wheel({ shiftKey: true }, true), undefined);
  assert.equal(wheel(shiftedX), undefined);
  assert.deepEqual(wheel({ ...shiftedX, altKey: true }, true), { kind: "timeZoom", factor: 1.1 });
  assert.deepEqual(wheel({ ...shiftedX, ctrlKey: true }), { kind: "heightZoom", factor: 0.9 });
  assert.deepEqual(wheel({ deltaX: -200 }), { kind: "timePan", pixels: -100 });
  assert.deepEqual(wheel({ ctrlKey: true }), { kind: "heightZoom", factor: 0.9 });
  assert.deepEqual(wheel({ shiftKey: true, ctrlKey: true }), { kind: "timeZoom", factor: 0.9 });
  assert.deepEqual(wheel({ shiftKey: true, altKey: true }, true), {
    kind: "heightZoom",
    factor: 1.1,
  });
});

test("tile queue deduplicates pending requests and replaces obsolete queued work", async () => {
  const { TileQueue } = await loadModule("packages/viewer/src/modules/tileRequests.ts", {});
  const queue = new TileQueue();
  const jobs = [];
  const cached = [];
  const enqueue = (key) =>
    queue.enqueue(
      key,
      () => {
        const job = Promise.withResolvers();
        jobs.push(job);
        return job.promise;
      },
      2,
      (loaded) => cached.push(loaded),
    );
  enqueue("first");
  enqueue("first");
  enqueue("second");
  enqueue("obsolete");
  assert.equal(jobs.length, 2);
  queue.clear();
  enqueue("first");
  enqueue("last");
  enqueue("last");
  assert.equal(jobs.length, 2);
  jobs[0].resolve(false);
  await new Promise(setImmediate);
  assert.equal(jobs.length, 3);
  jobs[1].resolve(true);
  jobs[2].resolve(true);
  await new Promise(setImmediate);
  assert.deepEqual(cached, ["second", "last"]);
});

test("tile acceptance checks viewport, track revision, missing metadata and empty images", async () => {
  const { acceptTile } = await loadModule("packages/viewer/src/modules/tileRequests.ts", {});
  const tile = { revision: 4, width: 1, height: 1 };
  assert.ok(acceptTile(tile, 1, 1, 4, 4));
  assert.ok(acceptTile({ revision: 4, numBins: 0 }, 1, 1, 4, 4));
  for (const invalid of [
    null,
    { ...tile, width: 0 },
    { ...tile, height: 0 },
    { ...tile, revision: 3 },
  ])
    assert.ok(!acceptTile(invalid, 1, 1, 4, 4));
  assert.ok(!acceptTile(tile, 1, 2, 4, 4));
  assert.ok(!acceptTile(tile, 1, 1, 4, 5));
  assert.ok(!acceptTile(tile, 1, 1, 4, undefined));
});
test("overview requests missing bins in order and draws clipping without borders", async () => {
  const draws = [];
  const { collectWaveformTiles, drawWaveformRow } = await loadModule(
    "packages/viewer/src/modules/waveformRow.ts",
    {
      "../lib/waveform-renderer": {
        waveformTileRange: () => ({ firstTileIdx: 0, lastTileIdx: 2 }),
        waveformKey: (_, revision, level, index) => [revision, level, index].join(),
        WAV_CLIPPING_COLOR: 1,
        WAV_COLOR: 2,
        renderWaveformTiles: (options) => draws.push(options),
      },
    },
  );
  const missing = [];
  const metadata = { waveformRevision: 3, isClipped: true };
  const tiles = collectWaveformTiles({
    cache: new Map([["3,1,1", "ready"]]),
    metadata,
    level: 1,
    startSec: 0,
    endSec: 10,
    requestMissing: (_, index) => missing.push(index),
  });
  assert.deepEqual(tiles, ["ready"]);
  assert.deepEqual(missing, [0, 2]);
  const options = { tiles, metadata, needLineBorder: false, lineWidth: 1 };
  drawWaveformRow(options);
  assert.deepEqual(draws, [
    { ...options, color: 1, clampValues: false, needEnvelopeBorder: false },
    { ...options, color: 2, clampValues: true, needEnvelopeBorder: false },
  ]);
});

test("ten tracks share an in-flight batch, reorder with zero reads and refresh only affected layers", async () => {
  const { RenderMetadata, staleChannels } =
    await import("../packages/viewer/src/modules/renderMetadata.ts");
  const cache = new RenderMetadata();
  let wave = 1,
    spec = 1;
  const requests = [];
  const host = {
    async getAudioRenderMetadata(channels) {
      requests.push(channels);
      return channels.map(() => ({
        waveformRevision: wave,
        spectrogramRevision: spec,
        spectrogramWidth: 1,
        spectrogramHeight: 1,
      }));
    },
  };
  const tracks = new Map(
    Array.from({ length: 10 }, (_, trackId) => [
      trackId,
      { trackId, numChannels: 1, audioRevision: 0 },
    ]),
  );
  const [main, overview] = await Promise.all([
    cache.read(host, tracks, 0),
    cache.read(host, tracks, 0),
  ]);
  assert.equal(requests.length, 1);
  assert.equal(requests.pop().length, 10);
  assert.equal(main.get("0_0"), overview.get("0_0"));
  const reordered = await cache.read(host, new Map([...tracks].reverse()), 0);
  assert.equal(requests.length, 0);
  assert.deepEqual(staleChannels(main, reordered), { waveform: new Set(), spectrogram: new Set() });
  spec++;
  const display = await cache.read(host, tracks, 1);
  assert.equal(staleChannels(main, display).waveform.size, 0);
  assert.equal(staleChannels(main, display).spectrogram.size, 10);
  wave++;
  spec++;
  tracks.get(1).audioRevision++;
  const updated = await cache.read(host, tracks, 1);
  assert.deepEqual(requests.at(-1), [{ trackId: 1, channelIdx: 0 }]);
  assert.deepEqual(staleChannels(display, updated), {
    waveform: new Set(["1_0"]),
    spectrogram: new Set(["1_0"]),
  });
  const pending = cache.read(host, tracks, 2);
  tracks.delete(1);
  await cache.read(host, tracks, 2);
  assert.equal((await pending).has("1_0"), false);
});
test("missing metadata retries only missing channels", async () => {
  const { RenderMetadata } = await import("../packages/viewer/src/modules/renderMetadata.ts");
  const requests = [];
  const host = {
    async getAudioRenderMetadata(channels) {
      requests.push(channels);
      return channels.map(({ channelIdx }) =>
        channelIdx === 0 ? null : { spectrogramWidth: 1, spectrogramHeight: 1 },
      );
    },
  };
  const cache = new RenderMetadata();
  const tracks = new Map([[3, { trackId: 3, numChannels: 2, audioRevision: 1 }]]);
  await cache.read(host, tracks, 1);
  await cache.read(host, tracks, 1);
  assert.deepEqual(requests[1], [{ trackId: 3, channelIdx: 0 }]);
});

test("pending analysis hides stale spectrograms and preserves only unchanged waveforms", async () => {
  const { metadataForRender, staleChannels } =
    await import("../packages/viewer/src/modules/renderMetadata.ts");
  const tracks = new Map([[1, { trackId: 1, numChannels: 1, audioRevision: 3 }]]);
  const metadata = new Map([
    [
      "1_0",
      { waveformRevision: 3, spectrogramRevision: 5, spectrogramWidth: 10, spectrogramHeight: 20 },
    ],
  ]);
  const result = { tracks, metadata, analysisRevision: 4 };
  for (const current of [tracks, new Map(tracks)]) {
    const pending = metadataForRender(result, current, 5);
    assert.equal(pending.get("1_0").spectrogramWidth, 0);
    assert.equal(pending.get("1_0").spectrogramHeight, 0);
    assert.deepEqual(staleChannels(metadata, pending), {
      waveform: new Set(),
      spectrogram: new Set(["1_0"]),
    });
  }
  assert.equal(metadataForRender(result, tracks, 4), metadata);
  const replaced = new Map([[1, { ...tracks.get(1), audioRevision: 4 }]]);
  assert.equal(metadataForRender(result, replaced, 5).size, 0);
});
