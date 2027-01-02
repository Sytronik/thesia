import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileFunction } from "node:vm";

import { PanelState } from "../packages/vscode-protocol/src/index.ts";

const panelState = new PanelState();
// Exercise the built extension and native addon with only the VS Code API replaced.
const entry = resolve("apps/vscode/dist/extension.cjs");
const require = createRequire(entry);
const load = compileFunction(readFileSync(entry, "utf8"), ["module", "require", "__filename"]);
const directory = mkdtempSync(join(tmpdir(), "thesia-restore-"));
const offline = join(directory, "offline.wav");
const missing = join(directory, "missing.wav");
const present = resolve("samples/1kHz_1sec_sr24kHz.wav");
const uris = [offline, present, missing].map((path) => pathToFileURL(path).href);
const position = { startSec: 0.25, zoom: 2, scrollTop: 10 };
const state = new Map([
  ["thesia.session", { uris, position }],
  ["thesia.session.2", { uris: [] }],
  ["thesia.session.3", { uris, position }],
  ["thesia.session.other", true],
]);
let receive, snapshot, reply, serializer, show, groupsChanged, tabsChanged;
class TabInputWebview {
  viewType = "mainThreadWebview-thesia.panel";
}
const commands = [];
const opening = Promise.withResolvers();
let errors = [];
const disposers = [];
const panel = {
  title: "Thesia 1",
  visible: true,
  onDidDispose: (fn) => disposers.push(fn),
  onDidChangeViewState() {},
  webview: {
    asWebviewUri: (uri) => uri.fsPath,
    onDidReceiveMessage: (fn) => (receive = fn),
    postMessage(message) {
      if (message.snapshot || message.delta)
        snapshot = panelState.receive(message, () => assert.fail("Missing panel state"));
      if (message.snapshot) opening.resolve();
      if (message.errors) errors = message.errors;
      if (message.requestId) {
        if (message.error) reply.reject(Error(message.error));
        else reply.resolve(message.value);
      }
    },
  },
};
const vscode = {
  ExtensionMode: { Development: 2 },
  env: {},
  TabInputWebview,
  ViewColumn: { Active: 1 },
  Uri: {
    joinPath: (uri, ...parts) => ({ fsPath: join(uri.fsPath, ...parts) }),
    parse: (uri) => ({ scheme: "file", fsPath: fileURLToPath(uri) }),
  },
  commands: {
    registerCommand(name, handler) {
      if (name === "thesia.show") show = handler;
    },
    async executeCommand(...args) {
      commands.push(args);
    },
  },
  window: {
    createOutputChannel: () => ({ appendLine() {} }),
    tabGroups: {
      all: [
        { isActive: true, viewColumn: 1, tabs: [{ label: "source.ts" }] },
        {
          isActive: false,
          viewColumn: 2,
          tabs: [{ label: "other.ts" }, { label: panel.title, input: new TabInputWebview() }],
        },
      ],
      onDidChangeTabGroups(listener) {
        groupsChanged = listener;
        return { dispose: () => (groupsChanged = undefined) };
      },
      onDidChangeTabs(listener) {
        tabsChanged = listener;
      },
    },
    async showQuickPick(items) {
      assert.equal(items.length, 1);
      assert.equal(items[0].label, panel.title);
      assert.match(items[0].description, /offline\.wav/);
      return items[0];
    },
    createWebviewPanel: () => assert.fail("Restoration must reuse the existing editor"),
    registerWebviewPanelSerializer(type, handler) {
      assert.equal(type, "thesia.panel");
      serializer = handler;
    },
    registerCustomEditorProvider() {},
  },
};
const extension = {};
load(extension, (name) => (name === "vscode" ? vscode : require(name)), entry);
let requestId = 0;
function send(request) {
  reply = Promise.withResolvers();
  receive({ client: "test", requestId: ++requestId, request });
  return reply.promise;
}

try {
  mock.timers.enable({ apis: ["setTimeout"] });
  const groups = vscode.window.tabGroups;
  const layout = groups.all;
  groups.all = [];
  await extension.exports.activate({
    subscriptions: [],
    extensionUri: { fsPath: resolve("apps/vscode") },
    workspaceState: {
      keys: () => [...state.keys()],
      get: (key) => state.get(key),
      update: async (key, value) => state.set(key, value),
    },
    globalState: { get() {} },
  });

  // The first group can arrive before the window containing Thesia.
  groups.all = [layout[0]];
  groupsChanged();
  mock.timers.tick(750);
  assert.deepEqual(state.get("thesia.session"), { uris, position });
  groups.all = layout;
  groupsChanged();
  mock.timers.tick(500);
  assert.deepEqual(state.get("thesia.session.2"), { uris: [] }, "layout still settling");
  mock.timers.runAll();
  mock.timers.reset();
  assert.equal(state.get("thesia.session.2"), undefined, "tab closed before activation");
  assert.equal(state.get("thesia.session.other"), true);

  // Even a window arriving after cleanup can recover its background tab.
  const lateTab = { label: "Thesia 3", input: new TabInputWebview() };
  groups.all = [...layout, { isActive: false, viewColumn: 3, tabs: [lateTab] }];
  groupsChanged();
  assert.deepEqual(state.get("thesia.session.3"), { uris, position });
  groups.all = layout;
  tabsChanged({ closed: [lateTab] });
  groupsChanged();
  assert.equal(state.get("thesia.session.3"), undefined);

  // No focus changes on startup. Only an explicit picker action reveals the
  // restored background tab, which VS Code has not deserialized yet.
  assert.deepEqual(commands, []);
  await show();
  assert.deepEqual(commands, [
    ["workbench.action.focusSecondEditorGroup"],
    ["workbench.action.openEditorAtIndex", 1],
  ]);
  await serializer.deserializeWebviewPanel(panel);
  await send({ kind: "ready", colormap: [0, 0, 0, 255, 255, 255, 255, 255] });
  await opening.promise;
  assert.deepEqual(snapshot.position, position);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    snapshot.tracks.map((t) => t.numChannels),
    [0, 1, 0],
  );
  const [offlineId, presentId, missingId] = snapshot.tracks.map((t) => t.trackId);
  assert.ok(snapshot.reloadErrors[offlineId] && snapshot.reloadErrors[missingId]);
  await send({
    kind: "position",
    position: { trackOrder: [missingId, presentId, offlineId], startSec: 0, zoom: 2, scrollTop: 0 },
  });
  assert.deepEqual(state.get("thesia.session").uris, [...uris].reverse());
  await send({ kind: "reloadTracks", trackIds: [offlineId] });
  await send({ kind: "ignoreReloadError", trackId: offlineId });
  assert.ok(snapshot.reloadErrors[offlineId]);
  assert.equal(
    (
      await send({
        kind: "getAudioRenderMetadata",
        channels: [{ trackId: offlineId, channelIdx: 0 }],
      })
    )[0],
    null,
  );
  await send({ kind: "removeTracks", trackIds: [missingId] });
  assert.deepEqual(state.get("thesia.session").uris, [uris[1], uris[0]]);

  // Restoring the file should replace the error row in place, including both channels.
  copyFileSync(resolve("samples/stereo/sample_48k.wav"), offline);
  await send({ kind: "reloadTracks", trackIds: [offlineId] });
  assert.deepEqual(snapshot.reloadErrors, {});
  assert.deepEqual(
    snapshot.tracks.map((t) => [t.trackId, t.numChannels]),
    [
      [offlineId, 2],
      [presentId, 1],
    ],
  );
  assert.equal(
    (
      await send({
        kind: "getAudioRenderMetadata",
        channels: [{ trackId: offlineId, channelIdx: 1 }],
      })
    )[0].sampleRate,
    48000,
  );

  // Only a subsequent reload failure leaves decoded audio to fall back on.
  copyFileSync(resolve("samples/invalid_audio.wav"), offline);
  await send({ kind: "reloadTracks", trackIds: [offlineId] });
  assert.ok(snapshot.reloadErrors[offlineId]);
  await send({ kind: "ignoreReloadError", trackId: offlineId });
  assert.deepEqual(snapshot.reloadErrors, {});
  assert.equal(
    (
      await send({
        kind: "getAudioRenderMetadata",
        channels: [{ trackId: offlineId, channelIdx: 1 }],
      })
    )[0].sampleRate,
    48000,
  );
} finally {
  mock.timers.reset();
  disposers.forEach((dispose) => dispose());
  rmSync(directory, { recursive: true, force: true });
}
