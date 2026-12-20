import { MAX_PX_PER_SEC, FIT_TOLERANCE_SEC } from "@thesia/viewer/prototypes/constants/tracks";

export function timelineGeometry(
  width: number,
  maxTrackSec: number,
  startSec: number,
  pxPerSec: number,
) {
  const endSec = startSec + width / Math.max(pxPerSec, 1e-8);

  function normalizeStartSec(start: number, scale: number, maxEndSec: number) {
    return Math.min(Math.max(start, 0), Math.max(maxEndSec - width / Math.max(scale, 1e-8), 0));
  }
  function normalizePxPerSec(scale: number, start: number) {
    if (maxTrackSec - start < 1e-6) return Math.min(scale, MAX_PX_PER_SEC, 1e-8);
    const minimum = width / (maxTrackSec - start);
    return Math.min(Math.max(scale, minimum, 1e-8), Math.max(MAX_PX_PER_SEC, minimum));
  }
  function update(params: OptionalLensParams) {
    let start = params.startSec ?? startSec;
    let scale = params.pxPerSec ?? pxPerSec;
    if (start !== startSec) start = normalizeStartSec(start, scale, maxTrackSec);
    if (scale !== pxPerSec) scale = normalizePxPerSec(scale, start);
    return {
      startSec: start,
      pxPerSec: scale,
      isFit: start <= FIT_TOLERANCE_SEC && width >= (maxTrackSec - FIT_TOLERANCE_SEC) * scale,
    };
  }
  function move(sec: number, anchorRatio: number) {
    return { startSec: sec - (width / pxPerSec) * anchorRatio };
  }
  function resizeLeft(sec: number) {
    const start = normalizeStartSec(sec, MAX_PX_PER_SEC, endSec);
    return {
      startSec: start,
      pxPerSec: normalizePxPerSec(width / Math.max(endSec - start, 1e-8), start),
    };
  }
  function resizeRight(sec: number) {
    return { pxPerSec: normalizePxPerSec(width / Math.max(sec - startSec, 0), startSec) };
  }
  function zoomAt(factor: number, cursorX: number) {
    const scale = normalizePxPerSec(pxPerSec * factor, 0);
    return {
      startSec: normalizeStartSec(
        startSec + cursorX / pxPerSec - cursorX / scale,
        scale,
        maxTrackSec,
      ),
      pxPerSec: scale,
    };
  }
  function fit(newWidth: number, reset: boolean) {
    if (reset) return { startSec: 0, pxPerSec: newWidth / Math.max(maxTrackSec, 1e-8) };
    const start = normalizeStartSec(startSec, pxPerSec, maxTrackSec);
    return { startSec: start, pxPerSec: normalizePxPerSec(pxPerSec, start) };
  }
  return {
    endSec,
    normalizeStartSec,
    normalizePxPerSec,
    update,
    move,
    resizeLeft,
    resizeRight,
    zoomAt,
    fit,
  };
}
