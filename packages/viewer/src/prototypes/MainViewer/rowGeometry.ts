import { channelKey } from "../../modules/renderMetadata";
import type { AudioTrackViewportRow } from "@thesia/viewer/modules/AudioTrackViewport";
import { TIME_CANVAS_HEIGHT, TINY_MARGIN } from "@thesia/viewer/prototypes/constants/tracks";

export const FILE_DROP_INDICATOR_HEIGHT = 10;
export const TRACK_HEADER_HEIGHT = TIME_CANVAS_HEIGHT + TINY_MARGIN;

type LayoutRow = Omit<AudioTrackViewportRow, "rowKey"> & { rowKey: string | null };

// A saved file with no audio still occupies one row for its error and retry actions.
export function displayRows(channels: TrackChannels | undefined) {
  return channels?.length === 0 ? [null] : channels;
}

export function isAudioRow(row: LayoutRow): row is AudioTrackViewportRow {
  return row.rowKey !== null;
}

export function buildRows(
  trackIdsWithFileDropIndicator: number[],
  channelsByTrack: ChannelsByTrack,
  height: number,
  draggingTrackId: number,
) {
  let top = 0;
  const rows: LayoutRow[] = [];
  trackIdsWithFileDropIndicator.forEach((trackId) => {
    if (trackId === -1) {
      top += FILE_DROP_INDICATOR_HEIGHT;
      return;
    }
    displayRows(channelsByTrack.get(trackId))?.forEach((source) => {
      rows.push({
        rowKey: source ? channelKey(source) : null,
        channelIdx: source?.channelIdx ?? 0,
        trackId,
        top,
        hidden: trackId === draggingTrackId,
      });
      top += height;
    });
  });
  return rows;
}

function topAtHeight(row: LayoutRow, rowIdx: number, height: number, rowHeight: number) {
  return row.top + rowIdx * (rowHeight - height);
}

export function scrollAtCursor(
  layoutRows: LayoutRow[],
  height: number,
  baseHeight: number,
  newHeight: number,
  cursorY: number,
  scrollTopForZoom: number,
) {
  if (!layoutRows.length) return null;
  const contentY = scrollTopForZoom + cursorY - TRACK_HEADER_HEIGHT;
  const lastRowIdx = layoutRows.length - 1;
  let newContentY = 0;
  let foundAnchor = false;

  for (let rowIdx = 0; rowIdx < layoutRows.length; rowIdx += 1) {
    const row = layoutRows[rowIdx];
    const rowTop = topAtHeight(row, rowIdx, height, baseHeight);
    const newRowTop = topAtHeight(row, rowIdx, height, newHeight);
    if (contentY < rowTop) {
      newContentY = newRowTop + (contentY - rowTop);
      foundAnchor = true;
      break;
    }
    if (contentY <= rowTop + baseHeight) {
      const offsetRatio = (contentY - rowTop) / Math.max(baseHeight, 1e-8);
      newContentY = newRowTop + offsetRatio * newHeight;
      foundAnchor = true;
      break;
    }
  }

  if (!foundAnchor) {
    const row = layoutRows[lastRowIdx];
    const rowBottom = topAtHeight(row, lastRowIdx, height, baseHeight) + baseHeight;
    const newRowTop = topAtHeight(row, lastRowIdx, height, newHeight);
    newContentY = newRowTop + newHeight + (contentY - rowBottom);
  }

  return TRACK_HEADER_HEIGHT + newContentY - cursorY;
}

export function scrollAtCenter(
  layoutRows: LayoutRow[],
  height: number,
  baseHeight: number,
  newHeight: number,
  splitViewHeight: number,
  scrollTop: number,
) {
  const contentMiddle = scrollTop + splitViewHeight / 2;
  const rowIdx = layoutRows.findIndex(
    (row, candidateIdx) =>
      contentMiddle < topAtHeight(row, candidateIdx, height, baseHeight) + baseHeight,
  );
  const safeRowIdx = rowIdx === -1 ? Math.max(layoutRows.length - 1, 0) : Math.max(rowIdx, 0);
  const row = layoutRows[safeRowIdx];
  if (!row) return null;

  const rowTop = topAtHeight(row, safeRowIdx, height, baseHeight);
  const offsetInRow = contentMiddle - rowTop;
  const newOffsetInRow = (offsetInRow / Math.max(baseHeight, 1e-8)) * newHeight;

  const newContentMiddle = topAtHeight(row, safeRowIdx, height, newHeight) + newOffsetInRow;
  return newContentMiddle - splitViewHeight / 2;
}
