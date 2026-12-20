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
