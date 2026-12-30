import { Container, Graphics, Sprite } from "pixi.js";
import type { AudioRenderMetadata, FreqScale } from "../api/host";
import WasmAPI from "../api/wasm-wrapper";
import type { GpuTextureCache } from "../lib/audio-render-tiles";
import type { AudioTrackViewportRow } from "./AudioTrackViewport";

const spectrogramKey = (
  rowKey: string,
  revision: number,
  levelX: number,
  levelY: number,
  tileXIdx: number,
  tileYIdx: number,
) => `s:${rowKey}:${revision}:${levelX}:${levelY}:${tileXIdx}:${tileYIdx}`;
const log2Level = (scale: number) => Math.max(0, Math.floor(Math.log2(Math.max(scale, 1))));

export function createRowLayer(
  layer: Container,
  trackStartX: number,
  rowY: number,
  trackVisibleWidth: number,
  imageHeight: number,
) {
  const rowContainer = new Container();
  const rowMask = new Graphics()
    .rect(trackStartX, rowY, trackVisibleWidth, imageHeight)
    .fill({ color: 0xffffff });
  rowContainer.mask = rowMask;
  layer.addChild(rowContainer, rowMask);
  const background = new Graphics()
    .rect(trackStartX, rowY, trackVisibleWidth, imageHeight)
    .fill({ color: 0x000000 });
  rowContainer.addChild(background);
  return rowContainer;
}

export function dimSpectrogram(
  rowContainer: Container,
  blend: number,
  trackStartX: number,
  rowY: number,
  trackVisibleWidth: number,
  imageHeight: number,
) {
  if (blend < 0.5) {
    rowContainer.addChild(
      new Graphics()
        .rect(trackStartX, rowY, trackVisibleWidth, imageHeight)
        .fill({ color: 0x000000, alpha: Math.max(0, 1 - 2 * blend) }),
    );
  }
}

type SpectrogramOptions = {
  blend: number;
  maxTrackHz: number;
  hzRange: [number, number];
  pxPerSec: number;
  startSec: number;
  freqScale: FreqScale;
  imageHeight: number;
  width: number;
  tilePadding: number;
  visibleTileKeys: Set<string>;
  textureCache: GpuTextureCache;
  requestSpectrogramTile: (
    key: string,
    row: AudioTrackViewportRow,
    revision: number,
    levelX: number,
    levelY: number,
    tileXIdx: number,
    tileYIdx: number,
  ) => void;
  onTile: () => void;
};

export function drawSpectrogram(
  layer: Container,
  row: AudioTrackViewportRow,
  rowMetadata: AudioRenderMetadata,
  rowY: number,
  {
    blend,
    maxTrackHz,
    hzRange,
    pxPerSec,
    startSec,
    freqScale,
    imageHeight,
    width,
    tilePadding,
    visibleTileKeys,
    textureCache,
    requestSpectrogramTile,
    onTile,
  }: SpectrogramOptions,
) {
  if (
    blend <= 0 ||
    maxTrackHz <= 0 ||
    rowMetadata.spectrogramWidth === 0 ||
    rowMetadata.spectrogramHeight === 0
  ) {
    return;
  }
  const minHz = Math.max(hzRange[0], 0);
  const maxHz = Math.min(hzRange[1], maxTrackHz);
  if (!Number.isFinite(minHz) || !Number.isFinite(maxHz) || maxHz <= minHz) {
    return;
  }
  const basePxPerSec = rowMetadata.spectrogramWidth / Math.max(rowMetadata.durationSec, 1e-8);
  const levelX = log2Level(basePxPerSec / pxPerSec);
  const scaleX = 2 ** levelX;
  const tileSize = rowMetadata.spectrogramTileSize;
  const lodWidth = Math.ceil(rowMetadata.spectrogramWidth / scaleX);
  const maxTileXIdx = Math.max(Math.ceil(lodWidth / tileSize) - 1, 0);
  const sourceTop =
    rowMetadata.spectrogramHeight -
    WasmAPI.freqHzToPos(freqScale, minHz, rowMetadata.spectrogramHeight, 0, maxTrackHz, maxTrackHz);
  const sourceBottom =
    rowMetadata.spectrogramHeight -
    WasmAPI.freqHzToPos(freqScale, maxHz, rowMetadata.spectrogramHeight, 0, maxTrackHz, maxTrackHz);
  if (!Number.isFinite(sourceTop) || !Number.isFinite(sourceBottom) || sourceBottom <= sourceTop) {
    return;
  }
  const sourceHeight = Math.max(sourceBottom - sourceTop, 1e-8);
  const levelY = log2Level(sourceHeight / Math.max(imageHeight, 1));
  const scaleY = 2 ** levelY;
  const lodHeight = Math.ceil(rowMetadata.spectrogramHeight / scaleY);
  const maxTileYIdx = Math.max(Math.ceil(lodHeight / tileSize) - 1, 0);
  const firstTileXIdx = Math.max(
    Math.floor((startSec * basePxPerSec) / scaleX / tileSize) - tilePadding,
    0,
  );
  const lastTileXIdx = Math.min(
    Math.floor(((startSec + width / pxPerSec) * basePxPerSec) / scaleX / tileSize) + tilePadding,
    maxTileXIdx,
  );
  const firstTileYIdx = Math.max(Math.floor(sourceTop / scaleY / tileSize) - tilePadding, 0);
  const lastTileYIdx = Math.min(
    Math.floor(sourceBottom / scaleY / tileSize) + tilePadding,
    maxTileYIdx,
  );
  for (let tileYIdx = firstTileYIdx; tileYIdx <= lastTileYIdx; tileYIdx += 1) {
    for (let tileXIdx = firstTileXIdx; tileXIdx <= lastTileXIdx; tileXIdx += 1) {
      const key = spectrogramKey(
        row.rowKey,
        rowMetadata.spectrogramRevision,
        levelX,
        levelY,
        tileXIdx,
        tileYIdx,
      );
      visibleTileKeys.add(key);
      const cachedTexture = textureCache.get(key);
      if (!cachedTexture) {
        requestSpectrogramTile(
          key,
          row,
          rowMetadata.spectrogramRevision,
          levelX,
          levelY,
          tileXIdx,
          tileYIdx,
        );
        continue;
      }
      onTile();
      const { texture, originX, originY } = cachedTexture;
      const sprite = new Sprite(texture);
      sprite.x = ((originX * scaleX) / basePxPerSec - startSec) * pxPerSec;
      sprite.y =
        rowY + ((sourceBottom - (originY + texture.height) * scaleY) / sourceHeight) * imageHeight;
      sprite.width = (texture.width * scaleX * pxPerSec) / basePxPerSec;
      sprite.height = (texture.height * scaleY * imageHeight) / sourceHeight;
      layer.addChild(sprite);
    }
  }
}
