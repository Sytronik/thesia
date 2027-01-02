import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { loadModule } from "./load-module.mjs";

test("viewport draws clipped rows, stops idle frames and releases composite textures", async (t) => {
  const noop = () => {};
  const frames = new Set();
  const draws = [];
  const released = [];
  const events = [];
  let renderCount = 0;
  class Container {
    children = [];
    addChild(...items) {
      this.children.push(...items);
    }
  }
  class Graphics {
    clear() {}
    rect() {
      return this;
    }
    fill() {
      return this;
    }
  }
  class Application {
    stage = new Container();
    renderer = {
      resize: noop,
      generateTexture: () => ({ destroy: (source) => released.push(source) }),
    };
    async init(config) {
      assert.equal(config.autoStart, false);
    }
    render() {
      renderCount++;
    }
    destroy() {
      events.push("destroy");
    }
  }
  class Cache extends Map {
    constructor() {
      super();
    }
    releaseUploadedResources() {
      events.push("release");
    }
    destroyRetired() {
      events.push("retire");
    }
  }
  const slots = [];
  let cursor, layouts, effects;
  const jsx = (_, props) => {
    if (props.ref) props.ref.current = { style: {}, appendChild: noop };
  };
  const host = {
    getWaveformTile: async () => ({ revision: 1 }),
  };
  const { default: Viewport } = await loadModule(
    "packages/viewer/src/modules/AudioTrackViewport.tsx",
    {
      react: {
        useContext: () => 2,
        useRef: (current) => (slots[cursor++] ??= { current }),
        useMemo: (fn) => fn(),
        useEffect: (fn) => effects.push(fn),
        useLayoutEffect: (fn) => layouts.push(fn),
        useState(initial) {
          const i = cursor++;
          if (!(i in slots)) slots[i] = initial;
          return [
            slots[i],
            (value) => {
              slots[i] = typeof value === "function" ? value(slots[i]) : value;
            },
          ];
        },
      },
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "react-use-event-hook": (fn) => fn,
      "pixi.js": { Application, Container, Graphics, Rectangle: class {}, Sprite: class {} },
      "../api/wasm-wrapper": {},
      "../contexts": { useTileHost: () => host },
      "../lib/audio-render-tiles": { GpuTextureCache: Cache, WaveformTileCache: Cache },
      "../lib/waveform-renderer": {
        clamp: (x, a, b) => Math.min(b, Math.max(a, x)),
        destroyPixiChildren: (layer) => {
          layer.children = [];
        },
        waveformKey: (id, revision, level) => [id, revision, level].join(),
        waveformLevel: (_, scale) => (scale > 100 ? 1 : 2),
        waveformTileRange: () => ({ firstTileIdx: 0, lastTileIdx: 0 }),
        renderWaveformTiles: ({ layer, clampValues, color }) => {
          draws.push([color, clampValues]);
          layer.addChild({});
        },
        WAV_COLOR: 1,
        WAV_CLIPPING_COLOR: 2,
      },
      "../prototypes/constants/tracks": {
        TIME_CANVAS_HEIGHT: 16,
        TINY_MARGIN: 2,
        VERTICAL_AXIS_PADDING: 4,
      },
      "./AudioTrackViewport.module.scss": {},
      "./NumericText.module.scss": {},
    },
    { setTimeout: noop, clearTimeout: noop },
  );
  globalThis.requestAnimationFrame = (fn) => {
    frames.add(fn);
    return fn;
  };
  globalThis.cancelAnimationFrame = (fn) => frames.delete(fn);
  globalThis.document = { addEventListener: noop, removeEventListener: noop };
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
    delete globalThis.document;
  });
  const props = {
    rows: [{ rowKey: "0_0", trackId: 0, channelIdx: 0, top: 0, hidden: false }],
    getViewportRect: () => ({ left: 0, top: 0, width: props.width, height: 300 }),
    getScrollTop: () => 0,
    width: 500,
    rowHeight: 250,
    imageHeight: 242,
    startSec: 0,
    pxPerSec: 100,
    maxTrackHz: 24000,
    blend: 0,
    selectedTrackIds: [0],
    metadata: new Map([
      [
        "0_0",
        {
          sampleRate: 48000,
          durationSec: 10,
          waveformRevision: 1,
          spectrogramWidth: 32,
          spectrogramHeight: 32,
          isClipped: true,
        },
      ],
    ]),
    registerRenderRequest: noop,
    onFirstRender: () => events.push("first"),
  };
  function render() {
    cursor = 0;
    layouts = [];
    effects = [];
    Viewport(props);
    layouts.forEach((fn) => fn());
  }
  function frame(time) {
    assert.equal(frames.size, 1);
    const [fn] = frames;
    frames.clear();
    fn(time);
  }
  render();
  const cleanup = effects.map((fn) => fn()).filter((fn) => typeof fn === "function");
  await tick();
  render();
  await tick();
  render();
  frame(performance.now());
  assert.equal(renderCount, 1);
  assert.equal(frames.size, 0);
  assert.deepEqual(draws, [
    [2, false],
    [1, true],
  ]);
  props.pxPerSec = 200;
  render();
  await tick();
  render();
  frame(performance.now() + 50);
  frame(performance.now() + 250);
  assert.equal(frames.size, 0);
  assert.equal(events.filter((e) => e === "first").length, 1);
  // A resize must replace a pending frame before paint, then return to idle.
  render();
  assert.equal(frames.size, 1);
  const beforeResize = renderCount;
  props.width = 640;
  render();
  assert.equal(renderCount, beforeResize + 1);
  assert.equal(frames.size, 0);
  cleanup.forEach((fn) => fn());
  await tick();
  assert.deepEqual(released, [true, true, true, true, true, true]);
  assert.equal(events.at(-1), "destroy");
});
