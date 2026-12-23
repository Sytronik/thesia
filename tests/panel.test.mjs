import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import { defaultUserSettings, mergeUserSettings } from "../apps/vscode/src/userSettings.ts";
import * as settings from "../packages/viewer/src/api/settings.ts";
import * as protocol from "../packages/vscode-protocol/src/index.ts";
import { loadModule } from "./load-module.mjs";

async function openPanel(t, execute) {
  const directory = mkdtempSync(join(tmpdir(), "thesia-test-"));
  const disposers = [];
  const posts = [];
  const pending = new Map();
  const state = new Map();
  const store = { get: (key) => state.get(key), update: (key, value) => state.set(key, value) };
  let revision = 0;
  let receive,
    viewChanged,
    open,
    closeCount = 0;
  const panel = {
    visible: true,
    onDidDispose: (callback) => disposers.push(callback),
    onDidChangeViewState: (callback) => (viewChanged = callback),
    webview: {
      onDidReceiveMessage: (callback) => (receive = callback),
      postMessage(message) {
        posts.push(message);
        const request = pending.get(message.requestId);
        if (!request) return;
        pending.delete(message.requestId);
        if ("error" in message) request.reject(Error(message.error));
        else request.resolve(message.value);
      },
    },
  };
  const dispose = () => disposers.forEach((callback) => callback());
  t.after(() => {
    dispose();
    rmSync(directory, { recursive: true, force: true });
  });
  const { activate } = await loadModule("apps/vscode/src/extension.ts", {
    "@thesia/viewer/api/settings": settings,
    "@thesia/vscode-protocol": protocol,
    vscode: {
      commands: {
        registerCommand(name, handler) {
          if (name === "thesia.open") open = handler;
        },
      },
      env: {},
      ViewColumn: { Active: 1 },
      Uri: {
        parse: (uri) => ({ scheme: "file", fsPath: new URL(uri).pathname }),
        joinPath: () => ({ fsPath: "index.html" }),
      },
      window: {
        createOutputChannel: () => ({ appendLine() {} }),
        createWebviewPanel: () => panel,
        registerWebviewPanelSerializer() {},
        registerCustomEditorProvider() {},
      },
    },
    "node:os": { tmpdir: () => directory },
    "node:fs": { readFileSync: () => "" },
    "node:module": {
      createRequire: () => () => ({
        NapiSession: class {
          settings = defaultUserSettings;
          async execute(op) {
            const result = await execute(op);
            if (op.commonNormalize || op.commonGuardClipping) revision++;
            if (op.kind === "updateUserSettings") {
              this.settings = mergeUserSettings(this.settings, op);
              return JSON.stringify(this.settings);
            }
            if (result !== track) return result;
            const info = { ...JSON.parse(track), trackId: op.trackId, audioRevision: 0 };
            if (op.kind === "addTrack") return JSON.stringify({ added: [info] });
            if (op.kind === "reloadTrack")
              return JSON.stringify({
                updated: [{ ...info, audioRevision: ++revision }],
                failedIds: [],
              });
            return result;
          }
          close() {
            closeCount++;
          }
        },
      }),
    },
  });
  await activate({ subscriptions: [], globalState: store, workspaceState: store });
  let requestId = 0;
  function send(request, client = "first") {
    const deferred = Promise.withResolvers();
    pending.set(++requestId, deferred);
    receive({ requestId, client, request });
    return deferred.promise;
  }
  const opening = open({ scheme: "file", fsPath: "/a.wav", toString: () => "file:///a.wav" });
  await send({ kind: "ready", colormap: [] });
  await opening;
  return {
    send,
    posts,
    dispose,
    closeCount: () => closeCount,
    files: () => readdirSync(directory),
    hide() {
      panel.visible = false;
      viewChanged();
    },
    snapshot: () => posts.findLast((message) => message.snapshot).snapshot,
  };
}

const track = JSON.stringify({ channels: 1, sampleRate: 48000, durationSec: 2 });
test("panel forwards addon operations, copies binary slices and drops stale clients", async (t) => {
  const calls = [];
  const bytes = Buffer.from([99, 1, 2, 99]);
  const { send, posts, snapshot, dispose, closeCount } = await openPanel(t, async (op) => {
    calls.push(op);
    if (["getWaveformTile", "getSpectrogramTile", "getPlaybackChunk"].includes(op.kind))
      return bytes.subarray(1, 3);
    if (op.kind === "getAudioRenderMetadata") throw Error("missing");
    return track;
  });
  assert.deepEqual(calls.shift(), { kind: "addTrack", path: "/a.wav", trackId: 0 });
  assert.equal(snapshot().tracks[0].audioRevision, 0);
  for (const [kind, params] of [
    ["getTrackSummary", { trackId: 0 }],
    ["getAnalysisBounds", {}],
    ["getLimiterGainEnvelope", { trackId: 0 }],
    ["getWaveformTile", { trackId: 0, channel: 0, level: 1, tileIndex: 3 }],
    ["getSpectrogramTile", { trackId: 0, channel: 0, levelX: 1, levelY: 2, tileX: 0, tileY: 1 }],
    ["getPlaybackChunk", { trackId: 0, startFrame: 8 }],
  ]) {
    const result = await send({ kind, ...params });
    if (["getWaveformTile", "getSpectrogramTile", "getPlaybackChunk"].includes(kind)) {
      assert.ok(result instanceof ArrayBuffer);
      assert.deepEqual([...new Uint8Array(result)], [1, 2]);
    } else assert.deepEqual(result, JSON.parse(track));
    assert.deepEqual(calls.shift(), { kind, ...params });
  }
  await assert.rejects(
    send({ kind: "getAudioRenderMetadata", channels: [{ trackId: 0, channel: 0 }] }),
    /missing/,
  );
  assert.equal(calls.shift().kind, "getAudioRenderMetadata");
  await send({ kind: "reloadTrack", trackId: 0 });
  assert.equal(snapshot().tracks[0].audioRevision, 1);
  await send({ kind: "removeTrack", trackId: 0 });
  assert.deepEqual(calls.splice(0), [
    { kind: "reloadTrack", trackId: 0 },
    { kind: "removeTrack", trackId: 0 },
  ]);
  assert.equal(await send({ kind: "getTrackSummary", trackId: 0 }), null);
  await send({ kind: "ready", colormap: [] }, "second");
  const count = posts.length;
  void send({ kind: "getAnalysisBounds" });
  await tick();
  assert.equal(posts.length, count);
  assert.deepEqual(calls, []);
  dispose();
  dispose();
  assert.equal(closeCount(), 1);
});

test("four tiles may execute concurrently and a rejection releases a slot", async (t) => {
  const jobs = [];
  const { send } = await openPanel(t, (op) => {
    if (op.kind === "addTrack") return track;
    const job = Promise.withResolvers();
    jobs.push(job);
    return job.promise;
  });
  const requests = Array.from({ length: 5 }, (_, tileIndex) =>
    send({ kind: "getWaveformTile", trackId: 0, channel: 0, level: 0, tileIndex }),
  );
  await tick();
  assert.equal(jobs.length, 4);
  jobs[0].reject(Error("tile failed"));
  await assert.rejects(requests[0], /tile failed/);
  await tick();
  assert.equal(jobs.length, 5);
  for (const job of jobs.slice(1)) job.resolve(Buffer.from([1]));
  await Promise.all(requests.slice(1));
});

test("display updates serialize, allow playback and recover after rejection", async (t) => {
  const calls = [];
  const first = Promise.withResolvers();
  const { send, snapshot } = await openPanel(t, (op) => {
    if (op.kind === "addTrack") return track;
    calls.push(op);
    if (op.kind === "getPlaybackChunk") return Buffer.alloc(0);
    return calls.length === 1 ? first.promise : "null";
  });
  const failed = send({ kind: "updateUserSettings", dBRange: 60 });
  const next = send({ kind: "updateUserSettings", dBRange: 80 });
  await tick();
  assert.equal(snapshot().busy, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, "updateUserSettings");
  assert.deepEqual(calls[0], { kind: "updateUserSettings", dBRange: 60 });
  await send({ kind: "getPlaybackChunk", trackId: 0, startFrame: 0 });
  first.reject(Error("update failed"));
  await assert.rejects(failed, /update failed/);
  await next;
  assert.deepEqual(
    calls.map((op) => op.kind),
    ["updateUserSettings", "getPlaybackChunk", "updateUserSettings"],
  );
  assert.equal(snapshot().busy, false);
  assert.equal(snapshot().userSettings.dBRange, 80);
  assert.equal(snapshot().revision, 2);
  assert.equal(snapshot().tracks[0].audioRevision, 0);
});

test("uploads clean up failures and keep imported files until removal", async (t) => {
  let fail = false;
  let path;
  const { send, files, hide } = await openPanel(t, (op) => {
    if (op.kind === "addTrack") {
      path = op.path;
      if (fail) throw Error("bad audio");
    }
    return track;
  });
  const upload = "key";
  const start = () => send({ kind: "uploadStart", upload, size: 1, name: "clip.wav" });
  const chunk = (size = 1) =>
    send({ kind: "uploadChunk", upload, base64: Buffer.alloc(size).toString("base64") });
  const finish = () => send({ kind: "uploadFinish", upload });
  await start();
  await assert.rejects(finish(), /incomplete/);
  assert.deepEqual(files(), []);
  await start();
  await assert.rejects(chunk(2), /size/);
  assert.deepEqual(files(), []);
  await start();
  await assert.rejects(chunk(protocol.UPLOAD_CHUNK_BYTES + 4), /too large/);
  assert.deepEqual(files(), []);
  await start();
  await send({ kind: "uploadCancel", upload });
  assert.deepEqual(files(), []);
  fail = true;
  await start();
  await chunk();
  await assert.rejects(finish(), /bad audio/);
  assert.deepEqual(files(), []);
  fail = false;
  await start();
  await chunk();
  const trackId = await finish();
  assert.ok(existsSync(path));
  await send({ kind: "removeTrack", trackId });
  assert.deepEqual(files(), []);
  await start();
  hide();
  for (let i = 0; i < 100 && files().length; i++) await delay(10);
  assert.deepEqual(files(), []);
});

test("audio updates block playback and failed reloads keep the previous track", async (t) => {
  const barrier = Promise.withResolvers();
  const calls = [];
  let failed = true;
  const { send, snapshot } = await openPanel(t, (op) => {
    calls.push(op.kind);
    if (op.kind === "updateUserSettings") return barrier.promise;
    if (op.kind === "reloadTrack" && failed) throw Error("invalid replacement");
    if (op.kind === "getPlaybackChunk") return Buffer.alloc(0);
    return track;
  });
  const update = send({ kind: "updateUserSettings", commonGuardClipping: "Limiter" });
  const read = send({ kind: "getPlaybackChunk", trackId: 0, startFrame: 0 });
  await tick();
  assert.deepEqual(calls, ["addTrack", "updateUserSettings"]);
  barrier.resolve("null");
  await Promise.all([update, read]);
  assert.equal(calls.at(-1), "getPlaybackChunk");
  const before = snapshot();
  assert.equal(before.tracks[0].audioRevision, 1);
  await send({ kind: "reloadTrack", trackId: 0 });
  assert.equal(snapshot().reloadErrors[0], "invalid replacement");
  assert.deepEqual(snapshot().tracks, before.tracks);
  assert.equal(snapshot().revision, before.revision);
  failed = false;
  await send({ kind: "reloadTrack", trackId: 0 });
  assert.deepEqual(snapshot().reloadErrors, {});
  assert.equal(snapshot().tracks[0].audioRevision, 2);
  assert.equal(snapshot().revision, before.revision + 1);
});

test("panel disposal removes both partial and imported uploads", async (t) => {
  const { send, dispose, files } = await openPanel(t, () => track);
  for (const upload of ["complete", "partial"]) {
    await send({ kind: "uploadStart", upload, name: "sample.wav", size: 1 });
  }
  await send({ kind: "uploadChunk", upload: "complete", base64: "AA==" });
  await send({ kind: "uploadFinish", upload: "complete" });
  assert.equal(files().length, 2);
  dispose();
  for (let i = 0; i < 100 && files().length; i++) await delay(10);
  assert.deepEqual(files(), []);
});

test("scheduler skips queued work after close and releases both barriers", async () => {
  const { RequestScheduler } = await loadModule("apps/vscode/src/requestScheduler.ts", {
    "@thesia/viewer/api/settings": settings,
    "@thesia/vscode-protocol": protocol,
  });
  const events = [];
  let closed = false;
  const scheduler = new RequestScheduler(
    () => closed,
    () => events.push(scheduler.busy),
  );
  const first = Promise.withResolvers();
  const task = scheduler.enqueue(() => first.promise);
  await tick();
  const skipped = scheduler.enqueue(() => assert.fail("closed panel"));
  closed = true;
  first.reject(Error("interrupted"));
  await assert.rejects(task, /interrupted/);
  assert.equal(await skipped, undefined);
  await Promise.all([scheduler.barrier(), scheduler.barrier(true)]);
  assert.deepEqual(events, [true, true, true, false]);
});
