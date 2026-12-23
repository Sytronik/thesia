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
        channel: source?.channel ?? 0,
        trackId,
        top,
        hidden: trackId === draggingTrackId,
      });
      top += height;
    });
  });
  return rows;
}

function topAtHeight(row: LayoutRow, index: number, height: number, rowHeight: number) {
  return row.top + index * (rowHeight - height);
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
  const lastRowIndex = layoutRows.length - 1;
  let newContentY = 0;
  let foundAnchor = false;

  for (let rowIndex = 0; rowIndex < layoutRows.length; rowIndex += 1) {
    const row = layoutRows[rowIndex];
    const rowTop = topAtHeight(row, rowIndex, height, baseHeight);
    const newRowTop = topAtHeight(row, rowIndex, height, newHeight);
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
    const row = layoutRows[lastRowIndex];
    const rowBottom = topAtHeight(row, lastRowIndex, height, baseHeight) + baseHeight;
    const newRowTop = topAtHeight(row, lastRowIndex, height, newHeight);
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
  const rowIndex = layoutRows.findIndex(
    (row, index) => contentMiddle < topAtHeight(row, index, height, baseHeight) + baseHeight,
  );
  const safeRowIndex = rowIndex === -1 ? Math.max(layoutRows.length - 1, 0) : Math.max(rowIndex, 0);
  const row = layoutRows[safeRowIndex];
  if (!row) return null;

  const rowTop = topAtHeight(row, safeRowIndex, height, baseHeight);
  const offsetInRow = contentMiddle - rowTop;
  const newOffsetInRow = (offsetInRow / Math.max(baseHeight, 1e-8)) * newHeight;

  const newContentMiddle = topAtHeight(row, safeRowIndex, height, newHeight) + newOffsetInRow;
  return newContentMiddle - splitViewHeight / 2;
}
