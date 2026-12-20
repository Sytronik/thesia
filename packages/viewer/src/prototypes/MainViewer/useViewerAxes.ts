import { useMemo, useEffect, useState, useRef } from "react";
import useAxisMarkers from "@thesia/viewer/hooks/useAxisMarkers";
import WasmAPI from "../../api/wasm-wrapper";
import type { FreqScale } from "../../api/host";
import type { ViewerBindings } from "./MainViewer";
import {
  TIME_TICK_SIZE,
  TIME_BOUNDARIES,
  AMP_TICK_NUM,
  AMP_BOUNDARIES,
  FREQ_TICK_NUM,
  FREQ_BOUNDARIES,
  DB_TICK_NUM,
  DB_BOUNDARIES,
} from "@thesia/viewer/prototypes/constants/tracks";

type AxisInputs = {
  startSec: number;
  endSec: number;
  maxTrackSec: number;
  trackIds: number[];
  width: number;
  pxPerSec: number;
  ampRange: [number, number];
  imgHeight: number;
  maxTrackHz: number;
  hzRange: [number, number];
  freqScale: FreqScale;
  colorBarHeight: number;
  needsRefresh: boolean;
  revision?: number;
  getAnalysisBounds: ViewerBindings["getAnalysisBounds"];
};
export function useViewerAxes({
  startSec,
  endSec,
  maxTrackSec,
  trackIds,
  width,
  pxPerSec,
  ampRange,
  imgHeight,
  maxTrackHz,
  hzRange,
  freqScale,
  colorBarHeight,
  needsRefresh,
  revision,
  getAnalysisBounds,
}: AxisInputs) {
  const timeMarkersDrawOptions = useMemo(
    () => ({ startSec, endSec, maxSec: maxTrackSec }),
    [endSec, maxTrackSec, startSec],
  );
  const timeMarkersAndLength = useAxisMarkers({
    scaleTable: TIME_TICK_SIZE,
    boundaries: TIME_BOUNDARIES,
    getMarkers: WasmAPI.calcTimeAxisMarkers,
    canvasLength: maxTrackSec > 0 ? width : 0,
    scaleDeterminant: pxPerSec,
    drawOptions: timeMarkersDrawOptions,
  });
  const timeUnitLabel = useMemo(() => {
    if (!trackIds.length) return "";

    const [markers] = timeMarkersAndLength;
    if (markers.length === 0) return "";
    return markers[markers.length - 1][1];
  }, [timeMarkersAndLength, trackIds]);

  const ampMarkersDrawOptions = useMemo(() => ({ ampRange }), [ampRange]);
  const ampMarkersAndLength = useAxisMarkers({
    scaleTable: AMP_TICK_NUM,
    boundaries: AMP_BOUNDARIES,
    getMarkers: WasmAPI.calcAmpAxisMarkers,
    canvasLength: imgHeight,
    scaleDeterminant: imgHeight,
    drawOptions: ampMarkersDrawOptions,
  });

  const freqMarkersDrawOptions = useMemo(
    () => ({ maxTrackHz, hzRange, freqScale }),
    [maxTrackHz, hzRange, freqScale],
  );
  const freqMarkersAndLength = useAxisMarkers({
    scaleTable: FREQ_TICK_NUM,
    boundaries: FREQ_BOUNDARIES,
    getMarkers: WasmAPI.calcFreqAxisMarkers,
    canvasLength: imgHeight,
    scaleDeterminant: imgHeight,
    drawOptions: freqMarkersDrawOptions,
  });

  const [minMaxdB, setMinMaxdB] = useState<{ mindB: number; maxdB: number }>({
    mindB: -100,
    maxdB: 0,
  });

  const dBMarkersAndLength = useAxisMarkers({
    scaleTable: DB_TICK_NUM,
    boundaries: DB_BOUNDARIES,
    getMarkers: WasmAPI.calcDbAxisMarkers,
    canvasLength: trackIds.length > 0 ? colorBarHeight : 0,
    scaleDeterminant: colorBarHeight,
    drawOptions: minMaxdB,
  });

  const boundsRequest = useRef(0);
  useEffect(() => {
    if (!trackIds.length || (revision === undefined ? !needsRefresh : !maxTrackSec)) return;
    const request = ++boundsRequest.current;
    void getAnalysisBounds().then((bounds) => {
      if (request === boundsRequest.current && bounds) setMinMaxdB(bounds);
    });
  }, [getAnalysisBounds, needsRefresh, revision, maxTrackSec, trackIds.length]);

  return {
    timeMarkersAndLength,
    timeUnitLabel,
    ampMarkersAndLength,
    freqMarkersAndLength,
    minMaxdB,
    dBMarkersAndLength,
  };
}
