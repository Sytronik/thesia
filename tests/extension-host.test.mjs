import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { withDisplayNames } from "../apps/vscode/src/displayNames.ts";
import {
  restorePosition,
  restoreUris,
  serializeSession,
} from "../apps/vscode/src/workspaceSession.ts";
import {
  defaultUserSettings,
  globalUserSettings,
  mergeUserSettings,
  migrateUserSettings,
  validateUserSettings,
} from "../apps/vscode/src/userSettings.ts";

test("collisions use shortest unique directories and number only uploads", () => {
  const tracks = ["a/shared", "b/shared", "c", "d", "e"].map((dir, trackId) => ({
    trackId,
    name: "song.wav",
    source: join(dir, "song.wav"),
  }));
  tracks.push({ trackId: 5, name: "unique.wav", source: "unique.wav" });
  const named = withDisplayNames(
    tracks,
    new Map([
      [1, "temp"],
      [4, "temp"],
    ]),
  );
  assert.deepEqual(
    named.map((track) => track.displayName),
    [
      join("shared", "song.wav"),
      "song.wav (1)",
      join("c", "song.wav"),
      join("d", "song.wav"),
      "song.wav (2)",
      undefined,
    ],
  );
  assert.equal(withDisplayNames(tracks, new Map())[0].displayName, join("a", "shared", "song.wav"));
  assert.ok(tracks.every((track) => !("displayName" in track)));
});

test("save permanent URIs once in display order and discard transient IDs", () => {
  const tracks = new Map([
    ["a", { trackId: 8 }],
    ["temporary", { trackId: 1 }],
    ["b", { trackId: 2 }],
    ["c", { trackId: 5 }],
  ]);
  const position = Object.freeze({
    trackOrder: [1, 2, 2, 42, 8],
    selectionAnchorId: 2,
    selectedTrackIds: [2],
    zoom: 3,
    startSec: 2,
    scrollTop: 4,
  });
  const saved = serializeSession(tracks, new Map([[1, "tmp"]]), position);
  assert.deepEqual(saved, {
    uris: ["b", "a", "c"],
    position: { zoom: 3, startSec: 2, scrollTop: 4 },
  });
  assert.deepEqual(restoreUris(saved, ["c", "new", "new"]), ["b", "a", "c", "new"]);
  assert.deepEqual(restoreUris(undefined, ["a", "a"]), ["a"]);
  assert.equal(
    serializeSession(new Map([["tmp", { trackId: 1 }]]), new Map([[1, "tmp"]])),
    undefined,
  );
});

test("partial STFT patches leave other settings and zero values intact", () => {
  const merged = mergeUserSettings(defaultUserSettings, { specSetting: { tOverlap: 8 }, blend: 0 });
  assert.deepEqual(merged.specSetting, { ...defaultUserSettings.specSetting, tOverlap: 8 });
  assert.equal(merged.blend, 0);
  assert.equal(merged.commonNormalize, defaultUserSettings.commonNormalize);
});

const key = "thesia.userSettings";
function settings(initial) {
  const values = new Map([[key, initial]]);
  return {
    get: (k) => values.get(k),
    update: async (k, v) => {
      values.set(k, v);
    },
  };
}

test("legacy settings move once and never replace an existing global preference", async () => {
  const legacy = { ...defaultUserSettings, dBRange: 90 };
  for (const existing of [undefined, defaultUserSettings]) {
    const workspace = settings(legacy);
    const global = settings(existing);
    await migrateUserSettings(global, workspace);
    assert.equal(global.get(key), existing ?? legacy);
    assert.equal(workspace.get(key), undefined);
  }
});

test("queued writes merge against the last success and recover from rejection", async () => {
  const store = settings();
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const calls = [];
  const queue = globalUserSettings({
    get: store.get,
    async update(k, v) {
      calls.push(v);
      if (calls.length === 1) {
        started.resolve();
        await gate.promise;
      }
      if (calls.length === 2) throw Error("write failed");
      await store.update(k, v);
    },
  });
  const first = queue.update({ blend: 0 });
  const failed = assert.rejects(queue.update({ dBRange: 70 }), /write failed/);
  const last = queue.update({ specSetting: { tOverlap: 8 } });
  await started.promise;
  assert.equal(calls.length, 1);
  gate.resolve();
  await Promise.all([first, failed, last]);
  assert.equal(calls[1].blend, 0);
  assert.equal(queue.read().blend, 0);
  assert.equal(queue.read().dBRange, 100);
  assert.equal(queue.read().specSetting.tOverlap, 8);
});

test("optimistic Memento reads cannot publish a pending or rejected write", async () => {
  const store = settings(defaultUserSettings);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const queue = globalUserSettings({
    get: (k) => structuredClone(store.get(k)),
    async update(k, value) {
      await store.update(k, value);
      if (value.dBRange === 70) {
        started.resolve();
        await gate.promise;
      }
    },
  });
  const failed = assert.rejects(queue.update({ dBRange: 70 }), /write failed/);
  await started.promise;
  const during = queue.read();
  gate.reject(Error("write failed"));
  await failed;
  assert.equal(during.dBRange, 100);
  assert.equal(queue.read().dBRange, 100);
  await queue.update({ blend: 0 });
  assert.equal(store.get(key).dBRange, 100);
  assert.equal(store.get(key).blend, 0);
});

test("new tabs read other windows' changes and writes refresh without a prior read", async () => {
  const store = settings(defaultUserSettings);
  const a = globalUserSettings(store);
  const b = globalUserSettings(store);
  await a.update({ dBRange: 80 });
  assert.equal(b.read().dBRange, 80);
  await b.update({ blend: 0 });
  await a.update({ dBRange: 100 });
  assert.equal(store.get(key).blend, 0);
  assert.equal(b.read().dBRange, 100);
});

test("a delayed versioned event cannot undo a newer change from another window", async () => {
  const store = settings();
  const a = globalUserSettings(store);
  const b = globalUserSettings(store);
  await a.update({ specSetting: { tOverlap: 2 } });
  const older = store.get(key);
  await b.update({ specSetting: { tOverlap: 8 } });
  assert.equal(a.read().specSetting.tOverlap, 8);
  await store.update(key, older);
  assert.equal(a.read().specSetting.tOverlap, 8);
  await a.update({ specSetting: { fOverlap: 2 } });
  assert.equal(store.get(key).specSetting.tOverlap, 8);
});

test("a stale storage read cannot roll back the previous tab's settings", async () => {
  const store = settings();
  const queue = globalUserSettings(store);
  await queue.update({ dBRange: 80 });
  await store.update(key, defaultUserSettings);
  await queue.update({ specSetting: { tOverlap: 2 } });
  assert.equal(store.get(key).dBRange, 80);
  assert.equal(store.get(key).specSetting.tOverlap, 2);
});

test("reject nonfinite and out-of-range display or normalization targets", () => {
  for (const blend of [NaN, -1, 1.1]) {
    assert.throws(() => validateUserSettings({ ...defaultUserSettings, blend }), /Blend/);
  }
  for (const target of [Infinity, 1]) {
    assert.throws(
      () =>
        validateUserSettings({ ...defaultUserSettings, commonNormalize: { type: "LUFS", target } }),
      /normalization target/,
    );
  }
  validateUserSettings({
    ...defaultUserSettings,
    blend: 1,
    commonNormalize: { type: "PeakdB", target: 0 },
  });
});

test("display name collisions preserve playback and in-flight summaries across renames", async () => {
  const { loadModule } = await import("./load-module.mjs");
  const { reconcileTracks } = await loadModule("apps/vscode/src/viewerTracks.ts", {});
  const track = { trackId: 1, name: "shared.wav", source: "/one/shared.wav", audioRevision: 0 };
  let count = 0;
  const read = async () => {
    count++;
    return {};
  };
  const original = reconcileTracks([], [track], read);
  const named = reconcileTracks(original, [{ ...track, displayName: "one/shared.wav" }], read);
  const alone = reconcileTracks(named, [track], read);
  assert.equal(named[0].displayName, "one/shared.wav");
  assert.equal(alone[0].displayName, undefined);
  assert.equal(original[0].playback, named[0].playback);
  assert.equal(original[0].playback, alone[0].playback);
  assert.equal(original[0].getSummary(), named[0].getSummary());
  const changed = reconcileTracks(alone, [{ ...track, audioRevision: 1 }], read);
  assert.notEqual(changed[0].playback, alone[0].playback);
  await changed[0].getSummary();
  assert.equal(count, 2);
});

test("recreated webviews restore the latest selection only within the same native session", () => {
  const position = {
    startSec: 0,
    zoom: 2,
    scrollTop: 0,
    trackOrder: [3, 2],
    selectedTrackIds: [3],
    selectionAnchorId: 3,
  };
  const local = {
    sessionId: "a",
    position: { ...position, selectedTrackIds: [2], selectionAnchorId: 2 },
  };
  assert.equal(restorePosition({ sessionId: "a", position }, local), local.position);
  assert.equal(restorePosition({ sessionId: "b", position }, local), position);
  assert.deepEqual(restorePosition({ sessionId: "b" }, local), {
    startSec: 0,
    zoom: 1,
    scrollTop: 0,
  });
});

test("position echoes and local selections bypass sends, real moves and zoom changes persist", async () => {
  const { positionChanged } = await import("../apps/vscode/src/workspaceSession.ts");
  const before = { trackOrder: [3, 2], zoom: 2 };
  assert.equal(
    positionChanged(before, {
      ...before,
      trackOrder: [3, 2],
      selectedTrackIds: [2],
      selectionAnchorId: 2,
    }),
    false,
  );
  assert.equal(positionChanged(before, { ...before, trackOrder: [2, 3] }), true);
  assert.equal(positionChanged(before, { ...before, zoom: 3 }), true);
});
