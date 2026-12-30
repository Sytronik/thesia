import type { TrackInfo } from "@thesia/viewer/api/host";

export type ReadPlaybackChunk = (
  trackId: number,
  startFrameIdx: number,
) => Promise<ArrayBuffer | null>;

// Keep one read in flight and a small queue on the Web Audio clock. A late
// chunk resumes at the next sample, without advancing the playhead in silence.
export function streamTrack(
  output: GainNode,
  track: TrackInfo,
  startSec: number,
  read: ReadPlaybackChunk,
  onFinish: (error?: unknown) => void,
) {
  const { context } = output;
  const { trackId, sampleRate, numChannels, durationSec } = track;
  const endFrameIdx = Math.round(durationSec * sampleRate);
  let nextFrameIdx = Math.round(Math.max(0, startSec) * sampleRate);
  let nextTime = 0;
  let stopped = false;
  let reading = false;
  const sources = new Set<AudioBufferSourceNode>();

  function stop() {
    stopped = true;
    for (const source of sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    sources.clear();
  }

  async function fill() {
    if (reading || stopped) return;
    reading = true;
    try {
      while (sources.size < 3 && nextFrameIdx < endFrameIdx) {
        const bytes = await read(trackId, nextFrameIdx);
        if (stopped) return;
        if (!bytes) {
          stop();
          onFinish();
          return;
        }
        const pcm = new Float32Array(bytes);
        const numFrames = pcm.length / numChannels;
        if (!Number.isInteger(numFrames) || !numFrames || nextFrameIdx + numFrames > endFrameIdx)
          throw new Error("Invalid audio chunk.");

        const buffer = context.createBuffer(numChannels, numFrames, sampleRate);
        for (let chIdx = 0; chIdx < numChannels; chIdx++) {
          buffer.copyToChannel(pcm.subarray(chIdx * numFrames, (chIdx + 1) * numFrames), chIdx);
        }
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(output);
        source.onended = () => {
          source.disconnect();
          sources.delete(source);
          void fill();
        };
        const when = Math.max(context.currentTime, nextTime);
        source.start(when);
        sources.add(source);
        nextTime = when + buffer.duration;
        nextFrameIdx += numFrames;
      }
      if (!sources.size) onFinish();
    } catch (error) {
      if (stopped) return;
      stop();
      onFinish(error);
    } finally {
      reading = false;
    }
  }

  void fill();
  return {
    get positionSec() {
      return nextFrameIdx / sampleRate - Math.max(0, nextTime - context.currentTime);
    },
    stop,
  };
}
