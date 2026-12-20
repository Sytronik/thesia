import { useRef, type RefObject } from "react";
import usePlaybackFrame from "../../hooks/usePlaybackFrame";

export function usePlaybackFollow(
  player: {
    isPlaying?: boolean;
    positionSecRef?: RefObject<number>;
    selectSecRef: RefObject<number>;
  },
  cursorSec: number | undefined,
  needFollowCursorRef: RefObject<boolean>,
  initialCursorSec: number | undefined,
  {
    startSec,
    endSec,
    width,
    pxPerSec,
  }: { startSec: number; endSec: number; width: number; pxPerSec: number },
  updateLensParams: (params: OptionalLensParams, turnOffFollowCursor?: boolean) => void,
) {
  const prevSelectSecRef = useRef(initialCursorSec ?? 0);
  usePlaybackFrame(!!player.isPlaying, cursorSec, () => {
    const selectSec = player.selectSecRef.current ?? 0;
    if (player.isPlaying) {
      if (
        needFollowCursorRef.current &&
        player.positionSecRef?.current != null &&
        (endSec < player.positionSecRef?.current || startSec > player.positionSecRef?.current)
      ) {
        updateLensParams({ startSec: player.positionSecRef?.current }, false);
      }
    } else {
      needFollowCursorRef.current = true;
      const diff = selectSec - prevSelectSecRef.current;
      if (Math.abs(diff) > 1e-6 && (endSec < selectSec || startSec > selectSec)) {
        let newStartSec = startSec + diff;
        const newEndSec = endSec + diff;

        if (newEndSec < selectSec || newStartSec > selectSec)
          newStartSec = selectSec - width / pxPerSec / 2;
        updateLensParams({ startSec: newStartSec }, false);
      }
    }
    prevSelectSecRef.current = selectSec;
  });
}
