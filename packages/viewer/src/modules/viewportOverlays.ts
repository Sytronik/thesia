import type { Graphics } from "pixi.js";
import type { AudioTrackViewportRow, AudioTrackViewportRect } from "./AudioTrackViewport";
import {
  TIME_CANVAS_HEIGHT,
  TINY_MARGIN,
  VERTICAL_AXIS_PADDING,
} from "../prototypes/constants/tracks";

export const HEADER_HEIGHT = TIME_CANVAS_HEIGHT + TINY_MARGIN;
type OverlayInputs = {
  rows: AudioTrackViewportRow[];
  imageHeight: number;
  getViewportRect: () => AudioTrackViewportRect | null;
  getScrollTop: () => number;
  isPlaying: boolean;
  getPlayheadSec: () => number | null;
  selectedTrackIds: number[];
  startSec: number;
  pxPerSec: number;
};

export function drawLoadingIndicators(
  layer: Graphics | null,
  current: OverlayInputs,
  showLoadingIndicator: boolean,
  timestamp: number,
) {
  if (!layer) return;
  layer.clear();
  if (!showLoadingIndicator) return;

  const rect = current.getViewportRect();
  if (!rect || rect.width <= 0 || rect.height <= 0) return;

  const scrollTop = current.getScrollTop();
  const radius = Math.max(8, Math.min(25, current.imageHeight * 0.25));
  const lineWidth = Math.max(2, Math.min(5, radius * 0.2));
  const centerX = rect.width / 2;
  const startAngle = (timestamp / 2000) * Math.PI * 2;
  const endAngle = startAngle + Math.PI * 1.5;
  let hasIndicator = false;

  current.rows.forEach((row) => {
    const rowY = HEADER_HEIGHT + row.top - scrollTop + VERTICAL_AXIS_PADDING;
    if (row.hidden || rowY + current.imageHeight < 0 || rowY > rect.height) return;
    const centerY = rowY + current.imageHeight / 2;
    layer.moveTo(centerX + Math.cos(startAngle) * radius, centerY + Math.sin(startAngle) * radius);
    layer.arc(centerX, centerY, radius, startAngle, endAngle);
    hasIndicator = true;
  });

  if (hasIndicator) {
    layer.stroke({ color: 0xffffff, width: lineWidth, alpha: 0.95 });
  }
}

export function drawPlayhead(playhead: Graphics, current: OverlayInputs, currentScrollTop: number) {
  playhead.clear();
  const sec = current.isPlaying ? current.getPlayheadSec() : null;
  const selectedTrackId = current.selectedTrackIds[current.selectedTrackIds.length - 1];
  if (sec !== null && selectedTrackId !== undefined) {
    const selectedRows = current.rows.filter(({ trackId }) => trackId === selectedTrackId);
    if (selectedRows.length > 0) {
      const x = (sec - current.startSec) * current.pxPerSec + 0.5;
      const top = HEADER_HEIGHT + selectedRows[0].top - currentScrollTop + VERTICAL_AXIS_PADDING;
      const bottom =
        HEADER_HEIGHT +
        (selectedRows[selectedRows.length - 1]?.top ?? 0) -
        currentScrollTop +
        VERTICAL_AXIS_PADDING +
        current.imageHeight;
      playhead.moveTo(x, top).lineTo(x, bottom).stroke({ color: 0xdddddd, width: 1 });
    }
  }
}
