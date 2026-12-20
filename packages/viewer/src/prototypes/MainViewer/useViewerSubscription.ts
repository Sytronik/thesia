import { useEffect } from "react";
import type { ViewerBindings, ViewerActions } from "./MainViewer";

export function useViewerSubscription(
  subscribe: ViewerBindings["subscribe"],
  {
    freqZoomIn,
    freqZoomOut,
    timeZoomIn,
    timeZoomOut,
    selectAll,
    fitTimeline,
    resetHzRange,
    resetAmpRange,
    dragOver,
    dragLeave,
    drop,
  }: ViewerActions,
) {
  useEffect(
    () =>
      subscribe({
        freqZoomIn,
        freqZoomOut,
        timeZoomIn,
        timeZoomOut,
        selectAll,
        fitTimeline,
        resetHzRange,
        resetAmpRange,
        dragOver,
        dragLeave,
        drop,
      }),
    [
      subscribe,
      freqZoomIn,
      freqZoomOut,
      timeZoomIn,
      timeZoomOut,
      selectAll,
      fitTimeline,
      resetHzRange,
      resetAmpRange,
      dragOver,
      dragLeave,
      drop,
    ],
  );
}
