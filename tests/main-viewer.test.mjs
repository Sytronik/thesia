import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./load-module.mjs";

// Exercise the viewer's public callbacks with a fixed split pane and label rectangles.
async function viewer(duration = 10, initialPosition) {
  const slots = [];
  let cursor, actions, pane, overview, viewport, layouts, effects, follow;
  const identity = (value) => value;
  const noop = () => {};
  const jsx = (_, props) => {
    if (props.setCanvasWidth) pane = props;
    if (props.resizeLensRight) overview = props;
    if (props.rows) viewport = props;
  };
  const props = {
    tracks: new Map(),
    initialPosition,
    maxTrackSec: duration,
    maxTrackHz: 24000,
    trackIds: [1, 2],
    selectedTrackIds: [2],
    erroredTrackIds: [],
    channelsByTrack: new Map([
      [1, [{ trackId: 1, channelIdx: 0 }]],
      [
        2,
        [
          { trackId: 2, channelIdx: 0 },
          { trackId: 2, channelIdx: 1 },
        ],
      ],
    ]),
    subscribe: (handlers) => {
      actions = handlers;
    },
    player: { selectSecRef: { current: 4 }, setSelectSec: noop },
  };
  const { default: MainViewer } = await loadModule(
    "packages/viewer/src/prototypes/MainViewer/MainViewer.tsx",
    {
      react: {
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
        useRef: (current) => (slots[cursor++] ??= { current }),
        useCallback: identity,
        useMemo: (fn) => fn(),
        useEffect: (fn) => effects.push(fn),
        useLayoutEffect: (fn) => layouts.push(fn),
      },
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "react-use-event-hook": identity,
      "react-hotkeys-hook": { useHotkeys: noop },
      "@thesia/viewer/hooks/useRefs": () => [
        {
          current: {
            1: { getBoundingClientRect: () => ({ y: 10, height: 250 }) },
            2: { getBoundingClientRect: () => ({ y: 260, height: 500 }) },
          },
        },
        noop,
      ],
      "@thesia/viewer/hooks/useAxisMarkers": () => [[], 0],
      "../../hooks/useRenderMetadata": { useRenderMetadata: () => new Map() },
      "../../hooks/usePlaybackFrame": (_playing, _cursor, callback) => {
        follow = callback;
      },
      "../../api/wasm-wrapper": {},
      "@thesia/viewer/prototypes/constants/tracks": await loadModule(
        "packages/viewer/src/prototypes/constants/tracks.ts",
        {},
      ),
      ...Object.fromEntries(
        [
          "./MainViewer.module.scss",
          "./AmpAxis",
          "./ColorMap",
          "./ErrorBox",
          "./FreqAxis",
          "./TrackInfo",
          "./TimeUnitSection",
          "./TrackInfoDragLayer",
          "./TrackAddButtonSection",
          "../../modules/SplitView",
          "../../modules/Locator",
          "@thesia/viewer/modules/AudioTrackViewport",
          "@thesia/viewer/prototypes/Overview/Overview",
          "@thesia/viewer/prototypes/MainViewer/TimeAxis",
        ].map((path) => [path, {}]),
      ),
    },
  );
  const render = () => {
    cursor = 0;
    overview = undefined;
    layouts = [];
    effects = [];
    MainViewer(props);
    for (const effect of effects) effect();
    return { props, pane, overview, viewport, actions, follow, render, resize };
  };
  const resize = (width) => {
    pane.setCanvasWidth(width + 2);
    render();
    for (const layout of layouts) layout();
    return render();
  };
  render();
  return resize(500);
}

test("fit, pointer anchoring, lens boundaries and playback follow", async () => {
  const { actions, render, viewport, props } = await viewer();
  assert.equal(viewport.pxPerSec, 50);
  actions.timeZoomIn();
  const zoom = render();
  assert.equal((4 - zoom.viewport.startSec) * zoom.viewport.pxPerSec, 200);
  zoom.overview.moveLens(20, 0);
  const right = render();
  assert.equal(right.viewport.startSec + right.overview.lensDurationSec, 10);
  right.overview.resizeLensLeft(0);
  assert.equal(render().viewport.pxPerSec, 50);
  render().overview.resizeLensRight(2);
  assert.equal(render().viewport.pxPerSec, 250);
  props.player.isPlaying = true;
  props.player.positionSecRef = { current: 6 };
  render().follow();
  assert.equal(render().viewport.startSec, 6);
});

test("the overview disappears with the last visible track and returns with a track", async () => {
  const { props, render, overview } = await viewer();
  assert.ok(overview);
  props.trackIds = [];
  assert.equal(render().overview, undefined);
  props.trackIds = [2];
  assert.ok(render().overview);
});

test("the first resized frame uses the fitted scale or clamps a zoomed timeline", async () => {
  const { pane, render } = await viewer();
  pane.setCanvasWidth(802);
  const fitted = render();
  assert.equal(fitted.viewport.width, 800);
  assert.equal(fitted.viewport.pxPerSec, 80);
  fitted.overview.resizeLensRight(5);
  render().overview.moveLens(10, 0);
  const zoomed = render();
  assert.equal(zoomed.viewport.startSec, 5);
  zoomed.pane.setCanvasWidth(962);
  const wider = render();
  assert.equal(wider.viewport.pxPerSec, 160);
  assert.equal(wider.viewport.startSec, 4);
});

test("empty, short, long, resized and restored timelines", async () => {
  for (const [duration, expected] of [
    [0, 100],
    [0.0001, 5000000],
    [100000, 0.005],
  ]) {
    const { viewport, resize } = await viewer(duration);
    assert.equal(viewport.pxPerSec, expected);
    if (duration) assert.equal(resize(750).viewport.pxPerSec, expected * 1.5);
  }
  const { viewport } = await viewer(20, { startSec: 3, zoom: 2, scrollTop: 0 });
  assert.equal(viewport.startSec, 3);
  assert.equal(viewport.pxPerSec, 50);
});

test("midpoints, drop gaps and cancellation keep mixed channel rows in order", async () => {
  const { actions, render, props } = await viewer();
  const drops = [];
  props.addDroppedFile = (paths, index) => drops.push([paths, index]);
  for (const [y, index] of [
    [0, 0],
    [134, 0],
    [135, 1],
    [509, 1],
    [510, 2],
    [999, 2],
  ]) {
    assert.equal(actions.dragOver(y), index);
    assert.deepEqual(
      render().viewport.rows.map((row) => row.top),
      [index === 0 ? 10 : 0, index < 2 ? 260 : 250, index < 2 ? 510 : 500],
    );
    actions.dragLeave();
    assert.deepEqual(
      render().viewport.rows.map((row) => row.top),
      [0, 250, 500],
    );
  }
  render().actions.drop(["sample.wav"], 135);
  assert.deepEqual(drops, [[["sample.wav"], 1]]);
});

test("vertical zoom anchors gaps, pending heights and points below the final row", async () => {
  const { buildRows, scrollAtCursor, scrollAtCenter, TRACK_HEADER_HEIGHT } = await loadModule(
    "packages/viewer/src/prototypes/MainViewer/rowGeometry.ts",
    {
      "@thesia/viewer/prototypes/constants/tracks": await loadModule(
        "packages/viewer/src/prototypes/constants/tracks.ts",
        {},
      ),
    },
  );
  const rows = buildRows(
    [1, -1, 2],
    new Map([
      [1, [{ trackId: 1, channelIdx: 0 }]],
      [
        2,
        [
          { trackId: 2, channelIdx: 0 },
          { trackId: 2, channelIdx: 1 },
        ],
      ],
    ]),
    250,
    2,
  );
  assert.deepEqual(
    rows.map((row) => row.hidden),
    [false, true, true],
  );
  const at = (y, base = 250) =>
    scrollAtCursor(rows, 250, base, base + 50, y + TRACK_HEADER_HEIGHT, 0);
  assert.equal(at(255), 50);
  assert.equal(at(385), 75);
  assert.equal(at(770), 150);
  assert.equal(at(460, 300), 75);
  assert.equal(scrollAtCenter(rows, 250, 250, 300, 770, 0), 75);
  assert.equal(scrollAtCenter([], 250, 250, 300, 770, 0), null);
});
