import type { AudioRenderMetadata } from "../api/host";
import type { WaveformTile } from "../api/tiles";
import type { WaveformTileCache } from "../lib/audio-render-tiles";
import {
  renderWaveformTiles,
  waveformKey,
  waveformTileRange,
  WAV_CLIPPING_COLOR,
  WAV_COLOR,
  type WaveformRenderOptions,
} from "../lib/waveform-renderer";

type RowRequest = {
  cache: WaveformTileCache;
  rowKey: string;
  metadata: AudioRenderMetadata;
  level: number;
  startSec: number;
  endSec: number;
  padding?: number;
  visibleKeys?: Set<string>;
  requestMissing?: (key: string, tileIdx: number) => void;
};

export function collectWaveformTiles({
  cache,
  rowKey,
  metadata,
  level,
  startSec,
  endSec,
  padding,
  visibleKeys,
  requestMissing,
}: RowRequest) {
  const { firstTileIdx, lastTileIdx } = waveformTileRange(
    metadata,
    level,
    startSec,
    endSec,
    padding,
  );
  const tiles: WaveformTile[] = [];
  for (let tileIdx = firstTileIdx; tileIdx <= lastTileIdx; tileIdx++) {
    const key = waveformKey(rowKey, metadata.waveformRevision, level, tileIdx);
    visibleKeys?.add(key);
    const tile = cache.get(key);
    if (tile) tiles.push(tile);
    else requestMissing?.(key, tileIdx);
  }
  return tiles;
}

export function drawWaveformRow(
  options: Omit<WaveformRenderOptions, "color" | "clampValues" | "needEnvelopeBorder">,
) {
  const { isClipped } = options.metadata;
  if (isClipped) {
    renderWaveformTiles({
      ...options,
      color: WAV_CLIPPING_COLOR,
      clampValues: false,
      needEnvelopeBorder: options.needLineBorder,
    });
  }
  renderWaveformTiles({
    ...options,
    color: WAV_COLOR,
    clampValues: isClipped,
    needEnvelopeBorder: options.needLineBorder && !isClipped,
  });
}
