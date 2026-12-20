import { useMemo, useState, type RefObject } from "react";
import useEvent from "react-use-event-hook";
import { insertionIndex } from "./insertionIndex";

export function useTrackDrag(
  trackIds: number[],
  trackInfosRef: RefObject<Record<string, TrackInfoElement>>,
  addDroppedFile?: (paths: string[], index: number) => void | Promise<void>,
) {
  const [fileDropIndex, setFileDropIndex] = useState<number>(-1);
  const [draggingTrackId, setDraggingTrackId] = useState(-1);

  const trackIdsWithFileDropIndicator = useMemo(() => {
    // >=0 means a normal track, -1 means a file drop indicator
    if (fileDropIndex === -1) return trackIds;
    const result = [...trackIds];
    result.splice(fileDropIndex, 0, -1);
    return result;
  }, [trackIds, fileDropIndex]);

  const calculateDropIndex = useEvent((clientY: number) => {
    return insertionIndex(trackIds, clientY, (id) =>
      trackInfosRef.current[String(id)]?.getBoundingClientRect(),
    );
  });

  const dragOver = useEvent((y: number) => {
    const index = calculateDropIndex(y);
    setFileDropIndex(index);
    return index;
  });
  const dragLeave = useEvent(() => setFileDropIndex(-1));
  const drop = useEvent((paths: string[], y: number) => {
    addDroppedFile?.(paths, calculateDropIndex(y));
    dragLeave();
  });

  const hideDraggingImage = useEvent((id: number) => setDraggingTrackId(id));
  const clearDraggingImage = useEvent(() => setDraggingTrackId(-1));
  return {
    fileDropIndex,
    draggingTrackId,
    trackIdsWithFileDropIndicator,
    dragOver,
    dragLeave,
    drop,
    hideDraggingImage,
    clearDraggingImage,
  };
}
