import type { AudioTrack } from "@thesia/viewer/api/host";

export type ReadPlaybackChunk = (
  trackId: number,
  startFrame: number,
) => Promise<ArrayBuffer | null>;

// Keep one read in flight and a small queue on the Web Audio clock. A late
// chunk resumes at the next sample, without advancing the playhead in silence.
export function streamTrack(
  output: GainNode,
  track: AudioTrack,
  startSec: number,
  read: ReadPlaybackChunk,
  onFinish: (error?: unknown) => void,
) {
  const { context } = output;
  const { trackId, sampleRate, channels, durationSec } = track;
  const endFrame = Math.round(durationSec * sampleRate);
  let nextFrame = Math.round(Math.max(0, startSec) * sampleRate);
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
      while (sources.size < 3 && nextFrame < endFrame) {
        const bytes = await read(trackId, nextFrame);
        if (stopped) return;
        if (!bytes) {
          stop();
          onFinish();
          return;
        }
        const pcm = new Float32Array(bytes);
        const frames = pcm.length / channels;
        if (!Number.isInteger(frames) || !frames || nextFrame + frames > endFrame)
          throw new Error("Invalid audio chunk.");

        const buffer = context.createBuffer(channels, frames, sampleRate);
        for (let ch = 0; ch < channels; ch++) {
          buffer.copyToChannel(pcm.subarray(ch * frames, (ch + 1) * frames), ch);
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
        nextFrame += frames;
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
      return nextFrame / sampleRate - Math.max(0, nextTime - context.currentTime);
    },
    stop,
  };
}
