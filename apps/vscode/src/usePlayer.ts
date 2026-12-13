import { useEffect, useLayoutEffect, useRef, useState } from "react";
import useEvent from "react-use-event-hook";
import type { AudioTrack, TimelinePosition } from "@thesia/viewer/api/host";
import { streamTrack, type ReadPlaybackChunk } from "./playback";

export default function usePlayer(
  track: AudioTrack | undefined,
  selectSecRef: React.RefObject<number>,
  setSelectSec: (sec: number) => void,
  read: ReadPlaybackChunk,
  report: (error: unknown) => void,
  initialVolume_dB: number,
  onPosition: (patch: Partial<TimelinePosition>) => void,
) {
  const [request, setRequest] = useState<{ sec: number } | null>(null);
  const lastRequest = useRef<typeof request>(null);
  const positionSecRef = useRef(0);
  const output = useRef<{ context: AudioContext; node: GainNode } | null>(null);
  const volume = useRef(10 ** (initialVolume_dB / 20));
  const setVolume_dB = useEvent((volume_dB: number) => {
    volume.current = 10 ** (volume_dB / 20);
    const node = output.current?.node;
    if (node) node.gain.setTargetAtTime(volume.current, node.context.currentTime, 0.005);
    onPosition({ volume_dB });
  });

  const pause = useEvent((error?: unknown) => {
    setRequest(null);
    if (error) report(error);
  });
  const togglePlay = useEvent(() => {
    if (request) return pause();
    if (!track) return;
    setRequest({ sec: selectSecRef.current });
  });
  const seek = useEvent((sec: number) => {
    if (!Number.isFinite(sec)) return;
    if (request) setRequest({ sec: Math.max(0, sec) });
    else setSelectSec(sec);
  });
  const jump = useEvent((seconds: number) =>
    seek((request ? positionSecRef.current : selectSecRef.current) + seconds),
  );
  const rewindToFront = useEvent(() => seek(0));

  useLayoutEffect(() => {
    if (!request || !track) {
      if (request) pause();
      void output.current?.context.suspend().catch(report);
      return;
    }
    // A plot click can change the track and seek in the same React update.
    // Only a track switch without an explicit seek keeps the current time.
    const sec = lastRequest.current === request ? positionSecRef.current : request.sec;
    lastRequest.current = request;
    try {
      if (!output.current) {
        const context = new AudioContext();
        context.addEventListener("error", () => {
          if (output.current?.context !== context) return;
          output.current = null;
          void context.close();
          pause(new Error("Audio output failed. Check the output device and try playing again."));
        });
        const node = context.createGain();
        node.gain.value = volume.current;
        node.connect(context.destination);
        output.current = { context, node };
      }
      const { context, node } = output.current;
      let cancelled = false;
      void context.resume().catch((error) => {
        if (!cancelled) pause(error);
      });
      const stream = streamTrack(node, track, sec, read, pause);
      let frame: number;
      const tick = () => {
        positionSecRef.current = stream.positionSec;
        frame = requestAnimationFrame(tick);
      };
      tick();
      return () => {
        cancelled = true;
        positionSecRef.current = stream.positionSec;
        cancelAnimationFrame(frame);
        stream.stop();
      };
    } catch (error) {
      pause(error);
    }
  }, [request, track, pause, read, report]);

  useEffect(() => {
    const hide = () => {
      if (document.hidden) pause();
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      void output.current?.context.close();
      output.current = null;
    };
  }, [pause]);

  return {
    isPlaying: !!request,
    positionSecRef,
    selectSecRef,
    setSelectSec,
    togglePlay,
    seek,
    jump,
    rewindToFront,
    setVolume_dB,
  };
}
