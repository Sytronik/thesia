import assert from "node:assert/strict";
import test from "node:test";
import { getViewerWheelAction } from "../packages/viewer/src/utils/viewerWheel.ts";
import { loadModule } from "./load-module.mjs";

test("tile bounds include exact right edges, cap padding and retain a partial final bin", async () => {
  const { waveformLevel, waveformTileRange, waveformKey } = await loadModule(
    "packages/viewer/src/lib/waveform-renderer.ts",
    { "pixi.js": {} },
  );
  const metadata = { sampleRate: 1024, waveformTileBins: 512, sampleCount: 4097 };
  const range = (start, end, padding) => waveformTileRange(metadata, 1, start, end, padding);
  assert.deepEqual(range(0, 1), { firstTile: 0, lastTile: 2 });
  assert.deepEqual(range(1, 2, 0), { firstTile: 1, lastTile: 2 });
  assert.deepEqual(range(2, 4), { firstTile: 1, lastTile: 4 });
  assert.deepEqual(range(5, 10, 0), { firstTile: 5, lastTile: 4 });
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
  assert.deepEqual(wheel({ deltaX: -200 }), { kind: "timePan", pixels: -100 });
  assert.deepEqual(wheel({ ctrlKey: true }), { kind: "heightZoom", factor: 0.9 });
  assert.deepEqual(wheel({ shiftKey: true, ctrlKey: true }), { kind: "timeZoom", factor: 0.9 });
  assert.deepEqual(wheel({ shiftKey: true, altKey: true }, true), {
    kind: "timeZoom",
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
  const { acceptTile, hasMissingSpectrogram } = await loadModule(
    "packages/viewer/src/modules/tileRequests.ts",
    {},
  );
  const tile = { revision: 4, width: 1, height: 1 };
  assert.ok(acceptTile(tile, 1, 1, 4, 4));
  assert.ok(acceptTile({ revision: 4, binCount: 0 }, 1, 1, 4, 4));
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
  const rows = [{ idChStr: "0_0" }];
  const metadata = new Map();
  assert.equal(hasMissingSpectrogram(rows, metadata), true);
  metadata.set("0_0", { spectrogramHeight: 0, spectrogramWidth: 4 });
  assert.equal(hasMissingSpectrogram(rows, metadata), true);
  metadata.get("0_0").spectrogramHeight = 1;
  assert.equal(hasMissingSpectrogram(rows, metadata), false);
});

test("overview requests missing bins in order and draws clipping without borders", async () => {
  const draws = [];
  const { collectWaveformTiles, drawWaveformRow } = await loadModule(
    "packages/viewer/src/modules/waveformRow.ts",
    {
      "../lib/waveform-renderer": {
        waveformTileRange: () => ({ firstTile: 0, lastTile: 2 }),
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
