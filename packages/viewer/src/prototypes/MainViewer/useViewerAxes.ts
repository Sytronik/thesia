import { useMemo } from "react";
import useAxisMarkers from "@thesia/viewer/hooks/useAxisMarkers";
import WasmAPI from "../../api/wasm-wrapper";
import type { FreqScale } from "../../api/host";
import type { AnalysisBounds } from "../../api/host";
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

  analysisBounds?: AnalysisBounds;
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

  analysisBounds: minMaxdB = { mindB: -100, maxdB: 0 },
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

  const dBMarkersAndLength = useAxisMarkers({
    scaleTable: DB_TICK_NUM,
    boundaries: DB_BOUNDARIES,
    getMarkers: WasmAPI.calcdBAxisMarkers,
    canvasLength: trackIds.length > 0 ? colorBarHeight : 0,
    scaleDeterminant: colorBarHeight,
    drawOptions: minMaxdB,
  });

  return {
    timeMarkersAndLength,
    timeUnitLabel,
    ampMarkersAndLength,
    freqMarkersAndLength,
    minMaxdB,
    dBMarkersAndLength,
  };
}
