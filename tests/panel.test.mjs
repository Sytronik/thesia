import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import { defaultUserSettings, mergeUserSettings } from "../apps/vscode/src/userSettings.ts";
import * as settings from "../packages/viewer/src/api/settings.ts";
import * as protocol from "../packages/vscode-protocol/src/index.ts";
import { loadModule } from "./load-module.mjs";

const ExtensionMode = { Production: 1, Development: 2 };
async function openPanel(t, execute, globalState, extensionMode = ExtensionMode.Production) {
  const directory = mkdtempSync(join(tmpdir(), "thesia-test-"));
  const disposers = [];
  const posts = [];
  const pending = new Map();
  const state = new Map();
  const writes = [];
  const stream = new protocol.PanelState();
  let failSave = false;
  const store = {
    get: (key) => state.get(key),
    keys: () => [...state.keys()],
    update: async (key, value) => {
      writes.push(key);
      if (failSave) {
        failSave = false;
        throw Error("persistence failed");
      }
      state.set(key, value);
    },
  };
  let revision = 0;
  let receive,
    viewChanged,
    open,
    provider,
    closeCount = 0;
  const panel = {
    visible: true,
    reveal() {
      panel.visible = true;
      viewChanged();
    },
    onDidDispose: (callback) => disposers.push(callback),
    onDidChangeViewState: (callback) => (viewChanged ??= callback),
    webview: {
      onDidReceiveMessage: (callback) => (receive = callback),
      postMessage(message) {
        posts.push(message);
        if (message.snapshot || message.delta)
          stream.receive(message, () => assert.fail("unexpected gap"));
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
      ExtensionMode,
      ViewColumn: { Active: 1 },
      Uri: {
        parse: (uri) => ({ scheme: "file", fsPath: new URL(uri).pathname }),
        joinPath: (_, ...parts) => ({ fsPath: parts.join("/") }),
      },
      window: {
        createOutputChannel: () => ({ appendLine() {} }),
        tabGroups: { all: [], onDidChangeTabs() {} },
        registerWebviewPanelSerializer() {},
        createWebviewPanel: () => panel,
        registerCustomEditorProvider(_, handler) {
          provider = handler;
        },
      },
    },
    "node:os": { tmpdir: () => directory },
    "node:fs": {
      readFileSync: (path) =>
        path === "index.html" ? readFileSync("apps/vscode/index.html", "utf8") : "<!-- csp -->",
    },
    "node:module": {
      createRequire: () => () => ({
        NapiSession: class {
          settings = defaultUserSettings;
          async execute(op) {
            const result = await execute(op);
            if (op.commonNormalize || op.commonGuardClipping) revision++;
            if (op.kind === "updateUserSettings") {
              this.settings = mergeUserSettings(this.settings, op);
              return JSON.stringify({ settings: this.settings });
            }
            if (result !== track) return result;
            const info = { ...JSON.parse(track), trackId: op.trackId, audioRevision: 0 };
            if (op.kind === "addTrack") return JSON.stringify({ added: [info] });
            if (op.kind === "reloadTracks") {
              revision++;
              return JSON.stringify({
                updated: op.trackIds.map((trackId) => ({
                  ...info,
                  trackId,
                  audioRevision: revision,
                })),
                failedIds: [],
                unchangedIds: [],
              });
            }
            if (op.kind === "removeTracks") return JSON.stringify({ removedIds: op.trackIds });
            return result;
          }
          close() {
            closeCount++;
          }
        },
      }),
    },
  });
  const subscriptions = [];
  await activate({
    extensionMode,
    subscriptions,
    globalState: globalState ?? store,
    workspaceState: store,
  });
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
    html: panel.webview.html,
    send,
    posts,
    dispose,
    session: () => state.get("thesia.session"),
    shutdown() {
      for (const subscription of subscriptions) subscription?.dispose?.();
    },
    async openWith(path) {
      const uri = { scheme: "file", fsPath: path, toString: () => "file://" + path };
      let disposed = false;
      provider.resolveCustomEditor(provider.openCustomDocument(uri), {
        dispose() {
          disposed = true;
        },
      });
      assert.equal(disposed, false);
      await tick();
      assert.ok(disposed);
      assert.ok(panel.visible);
    },
    closeCount: () => closeCount,
    files: () => readdirSync(directory),
    hide() {
      panel.visible = false;
      viewChanged();
    },
    show() {
      panel.visible = true;
      viewChanged();
    },
    writes,
    failSave() {
      failSave = true;
    },
    snapshot: () => stream.current,
  };
}

test("only development panels can load the local Vite client", async (t) => {
  const previous = process.env.THESIA_WEBVIEW_HMR;
  t.after(() => {
    if (previous === undefined) delete process.env.THESIA_WEBVIEW_HMR;
    else process.env.THESIA_WEBVIEW_HMR = previous;
  });
  process.env.THESIA_WEBVIEW_HMR = "1";
  const production = await openPanel(t, () => track);
  assert.doesNotMatch(production.html, /127[.]0[.]0[.]1|@vite/);
  const dev = await openPanel(t, () => track, undefined, ExtensionMode.Development);
  assert.match(dev.html, /http:\/\/127[.]0[.]0[.]1:5174\/@vite\/client/);
  assert.match(dev.html, /ws:\/\/127[.]0[.]0[.]1:5174/);
  assert.match(dev.html, /src\/dev.ts/);
});

const track = JSON.stringify({ numChannels: 1, sampleRate: 48000, durationSec: 2 });

test("Open With prefers the active restored panel even if another group restores last", async (t) => {
  const revealed = [];
  const subscriptions = [];
  let serializer, provider;
  const { activate } = await loadModule("apps/vscode/src/extension.ts", {
    "@thesia/viewer/api/settings": settings,
    "@thesia/vscode-protocol": protocol,
    "node:fs": { readFileSync: () => "" },
    vscode: {
      ExtensionMode,
      commands: { registerCommand() {} },
      Uri: { joinPath: () => ({ fsPath: "index.html" }) },
      window: {
        createOutputChannel: () => ({ appendLine() {} }),
        tabGroups: { all: [], onDidChangeTabs() {} },
        registerWebviewPanelSerializer(_, handler) {
          serializer = handler;
        },
        registerCustomEditorProvider(_, handler) {
          provider = handler;
        },
      },
    },
  });
  const state = { get() {}, keys: () => [], async update() {} };
  await activate({ subscriptions, globalState: state, workspaceState: state });
  t.after(() => {
    for (const subscription of subscriptions) subscription?.dispose?.();
  });
  for (const number of [1, 2]) {
    await serializer.deserializeWebviewPanel({
      title: `Thesia ${number}`,
      active: number === 1,
      visible: true,
      onDidDispose() {},
      onDidChangeViewState() {},
      webview: { onDidReceiveMessage() {} },
      reveal: () => revealed.push(number),
    });
  }
  provider.resolveCustomEditor({ uri: new URL("file:///new.wav") }, { dispose() {} });
  await tick();
  assert.deepEqual(revealed, [1]);
});

test("closing a tab clears its files, but shutting down the workspace keeps them", async (t) => {
  const closed = await openPanel(t, () => track);
  assert.deepEqual(closed.session().uris, ["file:///a.wav"]);
  closed.dispose();
  assert.equal(closed.session(), undefined);

  const restored = await openPanel(t, () => track);
  restored.shutdown();
  restored.dispose();
  assert.deepEqual(restored.session().uris, ["file:///a.wav"]);
});

test("Open With reveals the most recent tab, adds new files and reloads duplicates", async (t) => {
  const { hide, openWith, snapshot, posts, send } = await openPanel(t, () => track);
  hide();
  await openWith("/b.wav");
  await openWith("/a.wav");
  const selections = () => posts.filter((post) => "selectTrack" in post);
  assert.deepEqual(selections(), []);
  await send({ kind: "ready", colormap: [] }, "second");
  assert.deepEqual(selections(), [{ client: "second", selectTrack: 0 }]);
  await openWith("/b.wav");
  assert.deepEqual(selections().at(-1), { client: "second", selectTrack: 1 });
  assert.equal(selections().length, 2);
  assert.deepEqual(
    snapshot().tracks.map(({ name, audioRevision }) => [name, audioRevision]),
    [
      ["a.wav", 1],
      ["b.wav", 2],
    ],
  );
});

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
    ["getLimiterGainEnvelope", { trackId: 0 }],
    ["getWaveformTile", { trackId: 0, channelIdx: 0, level: 1, tileIdx: 3 }],
    [
      "getSpectrogramTile",
      { trackId: 0, channelIdx: 0, levelX: 1, levelY: 2, tileXIdx: 0, tileYIdx: 1 },
    ],
    ["getPlaybackChunk", { trackId: 0, startFrameIdx: 8 }],
  ]) {
    const result = await send({ kind, ...params });
    if (["getWaveformTile", "getSpectrogramTile", "getPlaybackChunk"].includes(kind)) {
      assert.ok(result instanceof ArrayBuffer);
      assert.deepEqual([...new Uint8Array(result)], [1, 2]);
    } else assert.deepEqual(result, JSON.parse(track));
    assert.deepEqual(calls.shift(), { kind, ...params });
  }
  await assert.rejects(
    send({ kind: "getAudioRenderMetadata", channels: [{ trackId: 0, channelIdx: 0 }] }),
    /missing/,
  );
  assert.equal(calls.shift().kind, "getAudioRenderMetadata");
  await send({ kind: "reloadTracks", trackIds: [0] });
  assert.equal(snapshot().tracks[0].audioRevision, 1);
  await send({ kind: "removeTracks", trackIds: [0] });
  assert.deepEqual(calls.splice(0), [
    { kind: "reloadTracks", trackIds: [0] },
    { kind: "removeTracks", trackIds: [0] },
  ]);
  assert.equal(await send({ kind: "getTrackSummary", trackId: 0 }), null);
  const { sessionId } = snapshot();
  assert.ok(sessionId);
  await send({ kind: "ready", colormap: [] }, "second");
  assert.equal(snapshot().sessionId, sessionId);
  const count = posts.length;
  void send({ kind: "getSnapshot" });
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
  const requests = Array.from({ length: 5 }, (_, tileIdx) =>
    send({ kind: "getWaveformTile", trackId: 0, channelIdx: 0, level: 0, tileIdx }),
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
  await send({ kind: "getPlaybackChunk", trackId: 0, startFrameIdx: 0 });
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
  await send({ kind: "removeTracks", trackIds: [trackId] });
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
    if (op.kind === "reloadTracks" && failed) throw Error("invalid replacement");
    if (op.kind === "getPlaybackChunk") return Buffer.alloc(0);
    return track;
  });
  const update = send({ kind: "updateUserSettings", commonGuardClipping: "Limiter" });
  const read = send({ kind: "getPlaybackChunk", trackId: 0, startFrameIdx: 0 });
  await tick();
  assert.deepEqual(calls, ["addTrack", "updateUserSettings"]);
  barrier.resolve("null");
  await Promise.all([update, read]);
  assert.equal(calls.at(-1), "getPlaybackChunk");
  const before = snapshot();
  assert.equal(before.tracks[0].audioRevision, 1);
  await send({ kind: "reloadTracks", trackIds: [0] });
  assert.equal(snapshot().reloadErrors[0], "invalid replacement");
  assert.deepEqual(snapshot().tracks, before.tracks);
  assert.equal(snapshot().revision, before.revision);
  failed = false;
  await send({ kind: "reloadTracks", trackIds: [0] });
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
  assert.deepEqual(events, [true, false]);
});

test("nine incremental imports and a five-track removal send deltas and save once per batch", async (t) => {
  const calls = [];
  const { send, snapshot, posts, writes } = await openPanel(t, (op) => {
    calls.push(op);
    return track;
  });
  assert.equal(posts.filter((p) => p.snapshot).length, 1);
  posts.length = writes.length = 0;
  await send({
    kind: "importUris",
    uris: Array.from({ length: 9 }, (_, i) => "file:///" + i + ".wav"),
  });
  assert.equal(snapshot().tracks.length, 10);
  assert.deepEqual(
    posts.flatMap((p) => p.delta?.tracks?.length ?? []),
    Array(9).fill(1),
  );
  assert.equal(posts.filter((p) => p.snapshot).length, 0);
  assert.deepEqual(writes, ["thesia.session"]);
  assert.deepEqual(
    posts.flatMap((p) => p.delta?.busy ?? []),
    [true, false],
  );
  posts.length = calls.length = writes.length = 0;
  const request = { kind: "removeTracks", trackIds: [1, 2, 3, 4, 5] };
  await send(request);
  assert.deepEqual(calls, [request]);
  assert.deepEqual(writes, ["thesia.session"]);
  assert.deepEqual(
    posts.flatMap((p) => p.delta?.removedIds ?? []),
    request.trackIds,
  );
  assert.equal(posts.filter((p) => p.snapshot).length, 0);
  assert.equal(snapshot().tracks.length, 5);
});

test("open tabs keep their display preferences while new tabs inherit merged window settings", async (t) => {
  const values = new Map();
  const globalState = {
    get: (key) => values.get(key),
    update: async (key, value) => values.set(key, value),
  };
  const a = await openPanel(t, () => track, globalState);
  const b = await openPanel(t, () => track, globalState);
  b.hide();
  await a.send({ kind: "updateUserSettings", blend: 0, controlsVisible: false });
  assert.equal(a.snapshot().userSettings.controlsVisible, false);
  b.show();
  assert.equal(b.snapshot().userSettings.controlsVisible, true);
  assert.equal(b.snapshot().userSettings.blend, defaultUserSettings.blend);
  await b.send({ kind: "updateUserSettings", dBRange: 80 });
  const c = await openPanel(t, () => track, globalState);
  assert.equal(c.snapshot().userSettings.controlsVisible, false);
  assert.equal(c.snapshot().userSettings.blend, 0);
  assert.equal(c.snapshot().userSettings.dBRange, 80);
  await c.send({ kind: "updateUserSettings", controlsVisible: true });
  const reopened = await openPanel(t, () => track, globalState);
  assert.equal(reopened.snapshot().userSettings.controlsVisible, true);
});

test("a panel retries failed preferences only when explicitly requested", async (t) => {
  let saved;
  const { send } = await openPanel(t, () => track, {
    get: () => saved,
    async update(_, value) {
      saved = value;
      if (value.blend === defaultUserSettings.blend) throw Error("write failed");
    },
  });
  const edit = { kind: "updateUserSettings", dBRange: 70, specSetting: { tOverlap: 8 } };
  await assert.rejects(send(edit), /write failed/);
  await send({ kind: "updateUserSettings", blend: 0, specSetting: { fOverlap: 2 } });
  assert.equal(saved.blend, 0);
  assert.equal(saved.dBRange, defaultUserSettings.dBRange);
  assert.equal(saved.specSetting.tOverlap, defaultUserSettings.specSetting.tOverlap);
  assert.equal(saved.specSetting.fOverlap, 2);
  await send(edit);
  assert.equal(saved.dBRange, 70);
  assert.equal(saved.specSetting.tOverlap, 8);
});

test("twenty blend inputs send one save, no snapshots and no addon configuration", async (t) => {
  const calls = [];
  const { send, posts, writes, snapshot, failSave } = await openPanel(t, (op) => {
    calls.push(op);
    return track;
  });
  posts.length = calls.length = writes.length = 0;
  const updates = [];
  const writer = settings.blendWriter((blend) =>
    updates.push(send({ kind: "updateUserSettings", blend })),
  );
  for (let i = 0; i < 20; i++) writer.edit(i / 20);
  writer.flush();
  const [effective] = await Promise.all(updates);
  assert.equal(effective.blend, 0.95);
  assert.equal(snapshot().userSettings.blend, 0.95);
  assert.equal(updates.length, 1);
  assert.equal(posts.filter((p) => p.snapshot || p.delta?.tracks).length, 0);
  assert.deepEqual(writes, ["thesia.userSettings"]);
  assert.deepEqual(calls, []);
  failSave();
  await assert.rejects(send({ kind: "updateUserSettings", blend: 0 }), /persistence/);
  assert.equal(snapshot().busy, false);
  await send({ kind: "updateUserSettings", blend: 0 });
  assert.equal(writes.length, 3);
  await send({ kind: "updateUserSettings", blend: 0 });
  assert.equal(writes.length, 3);
  const next = await send({ kind: "updateUserSettings", specSetting: { fOverlap: 2 } });
  assert.equal(next.specSetting.winMillisec, 40);
  assert.deepEqual(calls, [{ kind: "updateUserSettings", specSetting: { fOverlap: 2 } }]);
});

test("hidden edits recover on show and revision gaps request one fresh snapshot", async (t) => {
  const { send, hide, show, snapshot, posts } = await openPanel(t, () => track);
  const stream = new protocol.PanelState();
  const initial = posts.find((p) => p.snapshot);
  stream.receive(initial, () => assert.fail());
  posts.length = 0;
  hide();
  await send({ kind: "updateUserSettings", blend: 0 });
  assert.equal(posts.filter((p) => p.snapshot || p.delta).length, 0);
  show();
  assert.equal(snapshot().userSettings.blend, 0);
  assert.equal(posts.filter((p) => p.snapshot).length, 1);
  await send({ kind: "updateUserSettings", blend: 0.2 });
  const requests = [];
  for (const p of [...posts])
    if (p.delta) stream.receive(p, () => requests.push(send({ kind: "getSnapshot" })));
  await Promise.all(requests);
  assert.equal(requests.length, 1);
  stream.receive(
    posts.findLast((p) => p.snapshot),
    () => assert.fail(),
  );
  assert.deepEqual(stream.current, snapshot());
  assert.equal(
    stream.receive(initial, () => assert.fail()),
    undefined,
  );
  await send({ kind: "ready", colormap: [] }, "new");
  assert.equal(posts.findLast((p) => p.snapshot).client, "new");
});

test("disposing during a batch suppresses later replies and session writes", async (t) => {
  const job = Promise.withResolvers();
  const { send, posts, writes, dispose } = await openPanel(t, (op) =>
    op.kind === "removeTracks" ? job.promise : track,
  );
  writes.length = 0;
  void send({ kind: "removeTracks", trackIds: [0] });
  await tick();
  dispose();
  const count = posts.length;
  job.resolve(track);
  await tick();
  assert.equal(posts.length, count);
  assert.deepEqual(writes, ["thesia.session"]); // Only the close removes the session.
});

test("a delayed position echo after removal skips a second write, and a failed reorder can retry", async (t) => {
  const { send, writes, failSave } = await openPanel(t, () => track);
  await send({ kind: "importUris", uris: ["file:///b.wav", "file:///c.wav"] });
  const position = { zoom: 1, startSec: 0, scrollTop: 0, trackOrder: [0, 1, 2] };
  await send({ kind: "position", position });
  writes.length = 0;
  await send({ kind: "removeTracks", trackIds: [1] });
  await send({
    kind: "position",
    position: { ...position, trackOrder: [0, 2], selectedTrackIds: [0] },
  });
  assert.deepEqual(writes, ["thesia.session"]);
  const reorder = { kind: "position", position: { ...position, trackOrder: [2, 0] } };
  failSave();
  await assert.rejects(send(reorder), /persistence/);
  await send(reorder);
  await send(reorder);
  assert.deepEqual(writes, Array(3).fill("thesia.session"));
});
