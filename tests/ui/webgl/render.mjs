import { Application, RendererType } from "pixi.js";
import { initSync } from "thesia-wasm-module";
import module from "thesia-wasm-module/thesia_wasm_module_bg.wasm";
import { decodeSpectrogramTile, decodeWaveformTile } from "../../../packages/viewer/src/api/tiles";
import { GpuTextureCache } from "../../../packages/viewer/src/lib/audio-render-tiles";
import { drawWaveformRow } from "../../../packages/viewer/src/modules/waveformRow";
import {
  createRowLayer,
  drawSpectrogram,
} from "../../../packages/viewer/src/modules/spectrogramScene";
import metadata from "../../../dist/webgl/metadata.json";
import waveform from "../../../dist/webgl/wave.bin";
import spectrogram from "../../../dist/webgl/spec.bin";

const width = 256;
const height = 128;
const pxPerSec = 12;

async function check() {
  initSync({ module });
  const app = new Application();
  await app.init({
    width,
    height,
    preference: ["webgl"],
    preferWebGLVersion: 2,
    antialias: true,
    autoStart: false,
    backgroundAlpha: 0,
  });
  document.body.appendChild(app.canvas);
  const { gl, type } = app.renderer;
  if (type !== RendererType.WEBGL || !(gl instanceof WebGL2RenderingContext)) {
    throw Error("Expected Pixi WebGL 2");
  }

  // Read immediately after each draw, before WebKit presents and clears the buffer.
  function pixels() {
    app.render();
    const data = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    const error = gl.getError();
    if (error !== gl.NO_ERROR || gl.isContextLost()) throw Error("WebGL error " + error);
    return data;
  }

  const layer = createRowLayer(app.stage, 0, 0, width, height);
  const tile = decodeSpectrogramTile(spectrogram);
  const textureCache = new GpuTextureCache(4 * 1024 * 1024);
  const options = {
    blend: 1,
    maxTrackHz: 24000,
    hzRange: [0, 24000],
    freqScale: "Linear",
    width,
    imageHeight: height,
    pxPerSec,
    startSec: 0,
    tilePadding: 0,
    visibleTileKeys: new Set(),
    textureCache,
    requestSpectrogramTile(key, row, revision, levelX, levelY, x, y) {
      if (
        revision !== tile.revision ||
        levelX !== tile.levelX ||
        levelY !== tile.levelY ||
        x !== tile.tileXIdx ||
        y !== tile.tileYIdx
      )
        throw Error("Unexpected spectrogram tile " + key);
      textureCache.set(key, tile);
    },
    onTile() {},
  };
  const row = { trackId: 0, channelIdx: 0, rowKey: "0_0" };
  // Populate the cache on the first pass, then render the resolved tile.
  drawSpectrogram(layer, row, metadata, 0, options);
  drawSpectrogram(layer, row, metadata, 0, options);
  const spec = pixels();
  const shades = new Set();
  for (let i = 0; i < spec.length; i += 4) {
    if (spec[i + 3] && spec[i] === spec[i + 1] && spec[i] === spec[i + 2]) shades.add(spec[i]);
  }
  if (shades.size < 32) throw Error("Missing spectrogram, shades=" + shades.size);

  drawWaveformRow({
    layer,
    tiles: [decodeWaveformTile(waveform)],
    metadata,
    width,
    height,
    y: 0,
    pxPerSec,
    startSec: 0,
    ampRange: [-1, 1],
    needLineBorder: true,
  });
  const combined = pixels();
  let blue = 0;
  for (let i = 0; i < combined.length; i += 4) {
    if (combined[i + 2] > combined[i] + 80 && combined[i + 2] !== spec[i + 2]) blue++;
  }
  if (blue < width) throw Error("Missing waveform, blue pixels=" + blue);
  return "WebGL 2: spectrogram shades=" + shades.size + ", waveform pixels=" + blue;
}

const { passed, failed } = window.webkit.messageHandlers;
check().then(
  (result) => passed.postMessage(result),
  (error) => failed.postMessage(String(error) + "\n" + error.stack),
);
