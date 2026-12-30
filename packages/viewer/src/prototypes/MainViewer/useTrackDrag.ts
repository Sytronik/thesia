import { useMemo, useState, type RefObject } from "react";
import useEvent from "react-use-event-hook";
import { getInsertionIdx } from "./insertionIndex";

export function useTrackDrag(
  trackIds: number[],
  trackInfosRef: RefObject<Record<string, TrackInfoElement>>,
  addDroppedFile?: (paths: string[], dropIdx: number) => void | Promise<void>,
) {
  const [fileDropIdx, setFileDropIdx] = useState<number>(-1);
  const [draggingTrackId, setDraggingTrackId] = useState(-1);

  const trackIdsWithFileDropIndicator = useMemo(() => {
    // >=0 means a normal track, -1 means a file drop indicator
    if (fileDropIdx === -1) return trackIds;
    const result = [...trackIds];
    result.splice(fileDropIdx, 0, -1);
    return result;
  }, [trackIds, fileDropIdx]);

  const calculateDropIdx = useEvent((clientY: number) => {
    return getInsertionIdx(trackIds, clientY, (id) =>
      trackInfosRef.current[String(id)]?.getBoundingClientRect(),
    );
  });

  const dragOver = useEvent((y: number) => {
    const dropIdx = calculateDropIdx(y);
    setFileDropIdx(dropIdx);
    return dropIdx;
  });
  const dragLeave = useEvent(() => setFileDropIdx(-1));
  const drop = useEvent((paths: string[], y: number) => {
    addDroppedFile?.(paths, calculateDropIdx(y));
    dragLeave();
  });

  const hideDraggingImage = useEvent((id: number) => setDraggingTrackId(id));
  const clearDraggingImage = useEvent(() => setDraggingTrackId(-1));
  return {
    fileDropIdx,
    draggingTrackId,
    trackIdsWithFileDropIndicator,
    dragOver,
    dragLeave,
    drop,
    hideDraggingImage,
    clearDraggingImage,
  };
}
