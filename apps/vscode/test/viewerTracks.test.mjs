import assert from "node:assert/strict";
import test from "node:test";
import { reconcileTracks } from "../src/viewerTracks.ts";

test("batch import shares pending summaries even when duplicate names change the labels", async () => {
  const calls = [];
  const pending = Promise.withResolvers();
  const read = (id) => {
    calls.push(id);
    return pending.promise;
  };
  const a = { trackId: 0, name: "mix.wav", audioRevision: 0 };
  const b = { ...a, trackId: 1, displayName: "right/mix.wav" };
  const first = reconcileTracks([], [a], read);
  const before = first[0].getSummary();
  const both = reconcileTracks(first, [{ ...a, displayName: "left/mix.wav" }, b], read);
  assert.equal(both[0].displayName, "left/mix.wav");
  assert.equal(both[0].getSummary(), before);
  const second = both[1].getSummary();
  pending.resolve({ format: "WAV" });
  await Promise.all([before, second]);

  const remaining = reconcileTracks(both, [a], read);
  assert.equal(remaining[0].displayName, undefined);
  assert.equal(remaining[0].getSummary(), before);
  assert.deepEqual(calls, [0, 1]);
});

test("only a changed audio revision reloads its summary", async () => {
  const calls = [];
  const read = async (id) => {
    calls.push(id);
    return { loudness: calls.length };
  };
  const a = { trackId: 0, audioRevision: 0 };
  const b = { trackId: 1, audioRevision: 0 };
  const first = reconcileTracks([], [a, b], read);
  await Promise.all(first.map((track) => track.getSummary()));
  const next = reconcileTracks(first, [{ ...a }, { ...b, audioRevision: 1 }], read);
  assert.equal(next[0], first[0]);
  assert.equal((await next[0].getSummary()).loudness, 1);
  assert.equal((await next[1].getSummary()).loudness, 3);
  assert.deepEqual(calls, [0, 1, 1]);
});

test("a missing summary can be retried", async () => {
  let result = null;
  const [track] = reconcileTracks([], [{ trackId: 0, audioRevision: 0 }], async () => result);
  assert.equal(await track.getSummary(), null);
  result = { format: "WAV" };
  assert.equal(await track.getSummary(), result);
});
