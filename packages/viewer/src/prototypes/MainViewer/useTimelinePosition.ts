import { useEffect, useLayoutEffect, useRef } from "react";
import useEvent from "react-use-event-hook";
import type { TimelinePosition } from "../../api/host";
import type { timelineGeometry } from "./timelineGeometry";

type PositionInputs = {
  timeline: ReturnType<typeof timelineGeometry>;
  trackIds: number[];
  width: number;
  maxTrackSec: number;
  canvasIsFit: boolean;
  isLoading: boolean;
  initialPosition?: TimelinePosition;
  updateLensParams: (params: OptionalLensParams, turnOffFollowCursor?: boolean) => void;
  applyVerticalZoomScrollTop: (top: number) => number;
  ampRange: [number, number];
  requestedHzRange: [number, number];
  startSec: number;
  pxPerSec: number;
  height: number;
  onPosition?: (position: Partial<TimelinePosition>) => void;
};
export function useTimelinePosition({
  timeline,
  trackIds,
  width,
  maxTrackSec,
  canvasIsFit,
  isLoading,
  initialPosition,
  updateLensParams,
  applyVerticalZoomScrollTop,
  ampRange,
  requestedHzRange,
  startSec,
  pxPerSec,
  height,
  onPosition,
}: PositionInputs) {
  const prevTrackCountRef = useRef(0);
  const normalizePxPerSec = useEvent(timeline.normalizePxPerSec);
  const normalizeStartSec = useEvent(timeline.normalizeStartSec);
  // set LensParams when track list, width, or canvasIsFit change
  const setLensParamsForFitCanvas = useEvent((newWidth: number, _CanvasIsFit: boolean) => {
    updateLensParams(
      timeline.fit(newWidth, prevTrackCountRef.current === 0 || _CanvasIsFit),
      false,
    );
  });

  // Restore scroll even if the timeline has to wait for an offline file.
  const initialScrollTop = useRef(initialPosition?.scrollTop);
  useLayoutEffect(() => {
    if (width <= 0 || isLoading || initialScrollTop.current === undefined) return;
    applyVerticalZoomScrollTop(initialScrollTop.current);
    initialScrollTop.current = undefined;
  }, [width, isLoading, applyVerticalZoomScrollTop]);

  const restored = useRef(!initialPosition);
  useLayoutEffect(() => {
    if (width <= 0) return;
    if (!restored.current && initialPosition) {
      if (isLoading || (trackIds.length > 0 && maxTrackSec === 0)) return;
      if (maxTrackSec > 0) {
        const scale = normalizePxPerSec((width * initialPosition.zoom) / maxTrackSec, 0);
        updateLensParams({
          startSec: normalizeStartSec(initialPosition.startSec, scale, maxTrackSec),
          pxPerSec: scale,
        });
      }
      restored.current = true;
    } else if (trackIds.length > 0 && maxTrackSec > 0) {
      setLensParamsForFitCanvas(width, canvasIsFit);
    }
    prevTrackCountRef.current = trackIds.length;
  }, [
    trackIds,
    width,
    setLensParamsForFitCanvas,
    canvasIsFit,
    maxTrackSec,
    isLoading,
    initialPosition,
    normalizePxPerSec,
    normalizeStartSec,
    updateLensParams,
  ]);

  useEffect(() => {
    if (!restored.current || !width || !maxTrackSec) return;
    onPosition?.({
      ampRange,
      hzRange: [
        requestedHzRange[0],
        Number.isFinite(requestedHzRange[1]) ? requestedHzRange[1] : null,
      ],
      startSec,
      zoom: Math.max(1, (pxPerSec * maxTrackSec) / width),
      rowHeight: height,
    });
  }, [ampRange, requestedHzRange, width, maxTrackSec, startSec, pxPerSec, height, onPosition]);
}
