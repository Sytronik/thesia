import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { defaultUserSettings } from "../apps/vscode/src/userSettings.ts";
import { blendWriter } from "../packages/viewer/src/api/settings.ts";
import * as arrays from "../packages/viewer/src/utils/arrayUtils.ts";
import { loadModule } from "./load-module.mjs";

const noop = () => {};
const identity = (value) => value;

// Run the hook's state updaters explicitly, without mounting a native window.
async function trackHook(backend, host) {
  const state = [];
  let cursor = 0;
  const { default: useTracks } = await loadModule("apps/desktop/src/hooks/useTracks.ts", {
    react: {
      useMemo: (fn) => fn(),
      useState(initial) {
        const i = cursor++;
        if (i === state.length) state.push(initial);
        return [
          state[i],
          (value) => {
            state[i] = typeof value === "function" ? value(state[i]) : value;
          },
        ];
      },
      useRef(current) {
        const i = cursor++;
        return (state[i] ??= { current });
      },
      useEffect: noop,
    },
    "react-use-event-hook": identity,
    "@thesia/viewer/utils/arrayUtils": arrays,
    "src/api/viewer-host": { desktopViewerHost: host },
    "../api": backend,
  });
  return () => {
    cursor = 0;
    return useTracks(defaultUserSettings);
  };
}

function change(added = [], extra = {}) {
  return {
    added,
    updated: [],
    removedIds: [],
    failedIds: [],
    changedIds: [],
    unchangedIds: [],
    displayNames: {},
    invalidPaths: [],
    analysisBounds: { mindB: -90, maxdB: 0 },
    ...extra,
  };
}
function info(trackId) {
  return { trackId, numChannels: 1, sampleRate: 48000, durationSec: 2, audioRevision: 0 };
}

test("desktop inserts ordered results, shares one summary IPC and refreshes after reload", async () => {
  const calls = [];
  const backend = await loadModule("apps/desktop/src/api/backend-wrapper.ts", {
    "@tauri-apps/api/core": {
      invoke(command, args) {
        calls.push([command, args]);
        return { format: "WAV", globalLUFS: { type: "NegInfinity" } };
      },
    },
  });
  const batches = [];
  const render = await trackHook(
    {
      ...backend,
      reloadTracks: () =>
        change([], {
          updated: [{ ...info(0), audioRevision: 1, numChannels: 2 }],
          changedIds: [0],
        }),
    },
    {
      addTracks(inputs) {
        batches.push(inputs);
        return batches.length === 1
          ? change([info(0), info(1)])
          : change([info(2), info(4)], {
              displayNames: { 0: "a/shared.wav" },
              invalidPaths: ["invalid"],
            });
      },
    },
  );
  await render().addTracks(["first", "last"]);
  const original = render().tracks.get(0);
  const [a, b] = await Promise.all([original.getSummary(), original.getSummary()]);
  assert.equal(a, b);
  assert.equal(a.globalLUFS, -Infinity);
  assert.deepEqual(await render().addTracks(["new", "invalid", "new"], 1), ["invalid"]);
  assert.deepEqual(batches[1], [{ path: "new" }, { path: "invalid" }, { path: "new" }]);
  assert.deepEqual(render().trackIds, [0, 2, 4, 1]);
  assert.equal(render().tracks.get(0).displayName, "a/shared.wav");
  await render().tracks.get(0).getSummary();
  assert.deepEqual(calls, [["get_track_summary", { trackId: 0 }]]);
  await render().reloadTracks([0]);
  assert.equal(render().channelsByTrack.get(0).length, 2);
  await render().tracks.get(0).getSummary();
  assert.equal(calls.length, 2);
});

test("moves use post-removal indices and reinsert hidden IDs in supplied order", async () => {
  const render = await trackHook(
    { findIdByPath: () => -1 },
    { addTracks: (entries) => change(entries.map((_, i) => info(i))) },
  );
  await render().addTracks(["a", "b", "c", "d", "e"]);
  const initial = Object.freeze(render().trackIds);
  render().changeTrackOrder(0, 4);
  assert.deepEqual(render().trackIds, [1, 2, 3, 4, 0]);
  render().changeTrackOrder(4, 0);
  assert.deepEqual(render().trackIds, initial);
  const index = render().hideTracks(2, [4, 1]);
  await delay(0);
  assert.equal(index, 1);
  assert.deepEqual(render().trackIds, [0, 2, 3]);
  assert.deepEqual(render().hiddenTrackIds, [4, 1]);
  render().changeTrackOrder(index, 0);
  render().showHiddenTracks(0);
  assert.deepEqual(render().trackIds, [2, 4, 1, 0, 3]);
  assert.deepEqual(render().hiddenTrackIds, []);
  const group = render().hideTracks(2, [4, 1]);
  await delay(0);
  render().changeTrackOrder(group, 2);
  render().showHiddenTracks(2);
  assert.deepEqual(render().trackIds, [0, 3, 2, 4, 1]);
  assert.deepEqual(render().hiddenTrackIds, []);
});

test("ten open tracks use one desktop settings IPC, recover after failed persistence and accept partial updates", async () => {
  const calls = [];
  const backend = await loadModule("apps/desktop/src/api/backend-wrapper.ts", {
    "@tauri-apps/api/core": {
      invoke(command, { patch }) {
        calls.push([command, patch]);
        if (patch.dBRange === 50) throw Error("save failed");
        return {
          settings: {
            ...defaultUserSettings,
            dBRange: 120,
            specSetting: { ...defaultUserSettings.specSetting, ...patch.specSetting },
          },
          analysisBounds: {
            mindB: { type: "Finite", value: -120 },
            maxdB: { type: "Finite", value: 0 },
          },
        };
      },
    },
  });
  const render = await trackHook(backend, {
    ...backend,
    addTracks: () => change(Array.from({ length: 10 }, (_, i) => info(i))),
  });
  await render().addTracks(Array(10).fill("file"));
  const tracks = render().tracks;
  const pending = render().setdBRange(200);
  assert.equal(render().isLoading, true);
  await pending;
  assert.deepEqual(calls, [["update_user_settings", { dBRange: 200 }]]);
  assert.equal(render().dBRange, 120);
  assert.equal(render().tracks, tracks);
  assert.equal(render().isLoading, false);
  await render().setdBRange(50);
  assert.equal(render().isLoading, false);
  assert.match(render().settingsError, /save failed/);
  assert.equal(render().dBRange, 120);
  await render().setSpecSetting({ tOverlap: 8 });
  assert.equal(render().settingsError, "");
  assert.equal(render().specSetting.tOverlap, 8);
  assert.deepEqual(calls.at(-1)[1], { specSetting: { tOverlap: 8 } });
});

test("blend is saved after 150 ms and flushes on edit completion", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  const writer = blendWriter((v) => calls.push(v));
  writer.edit(1);
  writer.edit(0);
  t.mock.timers.tick(149);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  assert.deepEqual(calls, [0]);
  writer.edit(0.2);
  writer.flush();
  writer.flush();
  t.mock.timers.tick(200);
  assert.deepEqual(calls, [0, 0.2]);
});

test("startup is consumed once, delayed listeners detach and only drops filter and insert", async () => {
  const calls = [];
  const effects = [];
  const listeners = new Set();
  let detachCount = 0;
  const listen = async (callback) => {
    await Promise.resolve();
    const registration = { callback };
    listeners.add(registration);
    return () => {
      detachCount++;
      listeners.delete(registration);
    };
  };
  const window = { openedFiles: ["startup.WAV"] };
  let viewer;
  function jsx(type, props) {
    if (typeof type === "function") return type(props);
    if (props.addDroppedFile) viewer = props;
  }
  const { default: App } = await loadModule(
    "apps/desktop/src/App.tsx",
    {
      react: {
        useContext: () => ({}),
        useRef: (current) => ({ current }),
        useMemo: (f) => f(),
        useEffect: (f) => effects.push(f),
      },
      "react/jsx-runtime": { jsx, jsxs: jsx },
      "react-use-event-hook": identity,
      "react-hotkeys-hook": { useHotkeys: noop },
      "react-dnd": {},
      "react-dnd-touch-backend": {},
      "./api": {
        listenOpenFiles: listen,
        listenMenuOpenAudioTracks: listen,
        listenMenuRemoveSelectedTracks: listen,
      },
      "./api/viewer-bindings": { desktopBindings: {} },
      "./utils/osSpecifics": { isApple: noop },
      "./contexts": {},
      "./context-providers": {},
      "./hooks/usePlayer": noop,
      "./hooks/useGlobalEvents": { useGlobalEvents: noop },
      "./hooks/useTracks": () => ({
        trackIds: [],
        specSetting: {},
        hiddenTrackIds: [],
        addTracks: async (...args) => {
          calls.push(["add", ...args]);
          return args[0].filter((path) => path === "bad.wav");
        },
        reloadTracks: async (ids) => calls.push(["reload", ids]),
        refreshTracks: async () => calls.push("refresh"),
      }),
      "./lib/open-files-dialog": {
        getOpenFilesDialogHandler: identity,
        showFileOpenErrorMsg: (...args) => calls.push(["report", ...args]),
      },
      "@thesia/viewer/hooks/useBlend": { useBlend: (blend) => ({ blend }) },
      "@thesia/viewer/hooks/useSelectedTracks": () => ({ selectedTrackIds: [] }),
      "@thesia/viewer/hooks/useOverlayScrollbars": { useOverlayScrollbars: noop },
      "@thesia/viewer/prototypes/constants/tracks": { SUPPORTED_TYPES: ["wav"] },
      "@thesia/viewer/styles/App.scss": {},
      "@thesia/viewer/prototypes/MainViewer/MainViewer": {},
      "@thesia/viewer/prototypes/Control/Control": {},
      "@thesia/viewer/prototypes/ViewerLayout/ViewerLayout": {},
    },
    window,
  );
  App({ userSettings: {} });
  const mount = () => effects.map((effect) => effect()).filter(Boolean);
  mount().forEach((cleanup) => cleanup());
  assert.ok(!Object.hasOwn(window, "openedFiles"));
  const cleanups = mount();
  await delay(0);
  assert.equal(detachCount, 3);
  assert.equal(listeners.size, 3);
  assert.deepEqual(calls.splice(0), [["add", ["startup.WAV"]]]);
  await viewer.addDroppedFile(["good.wav", "skip.WAV", "bad.wav", "good.wav", "existing.wav"], 2);
  assert.deepEqual(calls.splice(0), [
    ["add", ["good.wav", "bad.wav", "good.wav", "existing.wav"], 2],
    ["report", ["skip.WAV"], ["bad.wav"]],
  ]);
  await viewer.openAudioTracksHandler(["skip.WAV", "existing.wav"]);
  assert.deepEqual(calls, [["add", ["skip.WAV", "existing.wav"]]]);
  cleanups.forEach((cleanup) => cleanup());
  await delay(0);
  assert.equal(listeners.size, 0);
  assert.equal(detachCount, 6);
});
