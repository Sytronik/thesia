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
  idChStr: string;
  metadata: AudioRenderMetadata;
  level: number;
  startSec: number;
  endSec: number;
  padding?: number;
  visibleKeys?: Set<string>;
  requestMissing?: (key: string, index: number) => void;
};

export function collectWaveformTiles({
  cache,
  idChStr,
  metadata,
  level,
  startSec,
  endSec,
  padding,
  visibleKeys,
  requestMissing,
}: RowRequest) {
  const { firstTile, lastTile } = waveformTileRange(metadata, level, startSec, endSec, padding);
  const tiles: WaveformTile[] = [];
  for (let index = firstTile; index <= lastTile; index++) {
    const key = waveformKey(idChStr, metadata.waveformRevision, level, index);
    visibleKeys?.add(key);
    const tile = cache.get(key);
    if (tile) tiles.push(tile);
    else requestMissing?.(key, index);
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
