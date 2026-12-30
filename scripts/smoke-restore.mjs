import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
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
const state = new Map([["thesia.session", { uris }]]);
let receive, snapshot, reply;
const opening = Promise.withResolvers();
let errors = [];
const disposers = [];
const panel = {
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
  env: {},
  ViewColumn: { Active: 1 },
  Uri: {
    joinPath: (uri, ...parts) => ({ fsPath: join(uri.fsPath, ...parts) }),
    parse: (uri) => ({ scheme: "file", fsPath: fileURLToPath(uri) }),
  },
  commands: {
    registerCommand() {},
  },
  window: {
    createOutputChannel: () => ({ appendLine() {} }),
    createWebviewPanel: () => panel,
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

  await send({ kind: "ready", colormap: [0, 0, 0, 255, 255, 255, 255, 255] });
  await opening.promise;
  assert.deepEqual(errors, []);
  assert.deepEqual(
    snapshot.tracks.map((t) => t.channels),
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
      await send({ kind: "getAudioRenderMetadata", channels: [{ trackId: offlineId, channel: 0 }] })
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
    snapshot.tracks.map((t) => [t.trackId, t.channels]),
    [
      [offlineId, 2],
      [presentId, 1],
    ],
  );
  assert.equal(
    (
      await send({ kind: "getAudioRenderMetadata", channels: [{ trackId: offlineId, channel: 1 }] })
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
      await send({ kind: "getAudioRenderMetadata", channels: [{ trackId: offlineId, channel: 1 }] })
    )[0].sampleRate,
    48000,
  );
} finally {
  disposers.forEach((dispose) => dispose());
  rmSync(directory, { recursive: true, force: true });
}
