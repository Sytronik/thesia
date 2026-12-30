// Run with node --experimental-strip-types --test apps/vscode/test/playback.test.mjs
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { streamTrack } from "../src/playback.ts";

const track = { trackId: 7, numChannels: 2, durationSec: 4, sampleRate: 2 };
const chunk = new Float32Array([0.1, 0.2, -0.1, -0.2]);

function audioOutput() {
  const sources = [];
  const context = {
    currentTime: 10,
    createBuffer(numChannels, numFrames, rate) {
      const planes = new Array(numChannels);
      return {
        duration: numFrames / rate,
        planes,
        copyToChannel(samples, index) {
          planes[index] = samples;
        },
      };
    },
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        start(when) {
          this.when = when;
          sources.push(this);
        },
        stop() {
          this.stopped = true;
        },
      };
    },
  };
  return { context, sources };
}

test("prefetch is bounded, contiguous and finishes after the last sample", async () => {
  const output = audioOutput();
  const reads = [];
  const finished = [];
  const stream = streamTrack(
    output,
    track,
    0.5,
    async (id, start) => {
      reads.push([id, start]);
      return start === 7 ? new Float32Array([0.3, -0.3]).buffer : chunk.buffer;
    },
    (error) => finished.push(error),
  );
  await setImmediate();
  assert.deepEqual(reads, [
    [7, 1],
    [7, 3],
    [7, 5],
  ]);
  assert.deepEqual(output.sources[0].buffer.planes, [chunk.slice(0, 2), chunk.slice(2)]);
  output.context.currentTime = 11;
  assert.equal(stream.positionSec, 1.5);
  output.sources[0].onended();
  await setImmediate();
  assert.deepEqual(
    output.sources.map((source) => source.when),
    [10, 11, 12, 13],
  );
  assert.equal(output.sources[3].buffer.duration, 0.5);
  assert.deepEqual(finished, []);
  for (const source of output.sources.slice(1)) source.onended();
  assert.deepEqual(finished, [undefined]);
});

test("a delayed read holds the playhead and cannot restart a stopped stream", async () => {
  const output = audioOutput();
  const pending = Promise.withResolvers();
  const stream = streamTrack(
    output,
    track,
    1,
    async (_, start) => (start === 2 ? chunk.buffer : pending.promise),
    assert.fail,
  );
  await setImmediate();
  output.context.currentTime = 15;
  output.sources[0].onended();
  assert.equal(stream.positionSec, 2);
  stream.stop();
  pending.resolve(chunk.buffer);
  await setImmediate();
  assert.equal(output.sources.length, 1);
});

test("a read failure cancels previously scheduled audio", async () => {
  const output = audioOutput();
  const failure = new Error("read failed");
  const finished = Promise.withResolvers();
  streamTrack(
    output,
    track,
    0,
    async (_, start) => {
      if (start > 0) throw failure;
      return chunk.buffer;
    },
    finished.resolve,
  );
  assert.equal(await finished.promise, failure);
  assert.equal(output.sources[0].stopped, true);
  assert.equal(output.sources[0].onended, null);
});
