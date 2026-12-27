import { useEffect } from "react";
import useEvent from "react-use-event-hook";

// The desktop cursor lives in a ref. Hosts with a reactive cursor can skip
// idle frames and redraw once when its value changes.
export default function usePlaybackFrame(
  isPlaying: boolean,
  cursorSec: number | undefined,
  update: () => void,
) {
  const draw = useEvent(update);
  useEffect(() => {
    if (cursorSec !== undefined && !isPlaying) {
      draw();
      return;
    }
    let frame: number;
    const tick = () => {
      draw();
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [cursorSec, isPlaying, draw]);
}
