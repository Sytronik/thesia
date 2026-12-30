import { Container, Mesh, MeshGeometry, Texture } from "pixi.js";

import type { AudioRenderMetadata } from "../api/host";
import type { WaveformTile } from "../api/tiles";

export const WAV_BORDER_COLOR = 0x000000;
export const WAV_COLOR = 0x1389eb;
export const WAV_CLIPPING_COLOR = 0xc42232;
export const WAV_IMG_SCALE = 2;
export const WAV_LINE_WIDTH = 1.75;
export const WAV_BORDER_WIDTH = 1.0;

const WAV_CAP_SEGMENTS = 12;
const WAV_JOIN_DOT_THRESHOLD = 0.9975;
const WAV_JOIN_MIN_X_DELTA = 0.25;

type WaveformEnvelopeMesh = {
  xs: number[];
  tops: number[];
  bottoms: number[];
};

export type WaveformRenderOptions = {
  layer: Container;
  tiles: WaveformTile[];
  metadata: AudioRenderMetadata;
  y: number;
  height: number;
  startSec: number;
  pxPerSec: number;
  width: number;
  ampRange: [number, number];
  color: number;
  clampValues: boolean;
  needLineBorder: boolean;
  needEnvelopeBorder: boolean;
  lineWidth?: number;
  borderWidth?: number;
};

export const waveformKey = (rowKey: string, revision: number, level: number, tileIdx: number) =>
  `w:${rowKey}:${revision}:${level}:${tileIdx}`;

export const waveformLevel = (sampleRate: number, pxPerSec: number, devicePixelRatio: number) => {
  const internalPxPerSec = pxPerSec * WAV_IMG_SCALE * devicePixelRatio;
  if (internalPxPerSec >= sampleRate / 2) return 0;

  const samplesPerDevicePixel = sampleRate / Math.max(pxPerSec * devicePixelRatio, 1e-8);
  return Math.max(0, Math.ceil(Math.log2(Math.max(samplesPerDevicePixel, 1))));
};

export const waveformTileRange = (
  metadata: AudioRenderMetadata,
  level: number,
  startSec: number,
  endSec: number,
  tilePadding = 1,
) => {
  const samplesPerBin = 2 ** level;
  const tileSpanSec = (metadata.numWaveformTileBins * samplesPerBin) / metadata.sampleRate;
  const maxTileIdx = Math.max(
    Math.ceil(metadata.numSamples / (metadata.numWaveformTileBins * samplesPerBin)) - 1,
    0,
  );
  return {
    firstTileIdx: Math.max(Math.floor(startSec / tileSpanSec) - tilePadding, 0),
    lastTileIdx: Math.min(Math.floor(endSec / tileSpanSec) + tilePadding, maxTileIdx),
  };
};

export const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

function appendCircleMesh(
  positions: number[],
  indices: number[],
  x: number,
  y: number,
  radius: number,
) {
  if (radius <= 0) return;
  const centerIdx = positions.length / 2;
  positions.push(x, y);
  for (let segmentIdx = 0; segmentIdx < WAV_CAP_SEGMENTS; segmentIdx += 1) {
    const angle = (segmentIdx / WAV_CAP_SEGMENTS) * Math.PI * 2;
    positions.push(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius);
  }
  for (let segmentIdx = 0; segmentIdx < WAV_CAP_SEGMENTS; segmentIdx += 1) {
    indices.push(
      centerIdx,
      centerIdx + 1 + segmentIdx,
      centerIdx + 1 + ((segmentIdx + 1) % WAV_CAP_SEGMENTS),
    );
  }
}

function appendLinePathMesh(
  positions: number[],
  indices: number[],
  points: number[],
  strokeWidth: number,
  drawCaps = true,
) {
  if (points.length < 2) return;
  const halfWidth = strokeWidth * 0.5;
  let firstCap: [number, number] | null = null;
  let lastCap: [number, number] | null = null;
  for (let coordIdx = 0; coordIdx + 3 < points.length; coordIdx += 2) {
    const x0 = points[coordIdx];
    const y0 = points[coordIdx + 1];
    const x1 = points[coordIdx + 2];
    const y1 = points[coordIdx + 3];
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) continue;
    const nx = (-dy / length) * halfWidth;
    const ny = (dx / length) * halfWidth;
    const base = positions.length / 2;
    positions.push(x0 + nx, y0 + ny, x0 - nx, y0 - ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny);
    indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    firstCap ??= [x0, y0];
    lastCap = [x1, y1];
  }

  const numPoints = points.length / 2;
  for (let pointIdx = 1; pointIdx < numPoints - 1; pointIdx += 1) {
    const prevX = points[(pointIdx - 1) * 2];
    const prevY = points[(pointIdx - 1) * 2 + 1];
    const x = points[pointIdx * 2];
    const y = points[pointIdx * 2 + 1];
    const nextX = points[(pointIdx + 1) * 2];
    const nextY = points[(pointIdx + 1) * 2 + 1];
    const prevDx = x - prevX;
    const prevDy = y - prevY;
    const nextDx = nextX - x;
    const nextDy = nextY - y;
    const prevLength = Math.hypot(prevDx, prevDy);
    const nextLength = Math.hypot(nextDx, nextDy);
    if (prevLength < 1e-6 || nextLength < 1e-6) continue;
    const isLocalYExtremum =
      ((prevDy <= 0 && nextDy >= 0) || (prevDy >= 0 && nextDy <= 0)) &&
      Math.max(Math.abs(prevDy), Math.abs(nextDy)) > 1e-3;
    if (
      !isLocalYExtremum &&
      Math.max(Math.abs(prevDx), Math.abs(nextDx)) < WAV_JOIN_MIN_X_DELTA &&
      Math.max(prevLength, nextLength) < halfWidth * 2
    )
      continue;
    const dot = (prevDx * nextDx + prevDy * nextDy) / (prevLength * nextLength);
    if (!isLocalYExtremum && dot > WAV_JOIN_DOT_THRESHOLD) continue;
    appendCircleMesh(positions, indices, x, y, halfWidth);
  }

  if (!drawCaps) {
    return;
  }
  if (firstCap && lastCap) {
    appendCircleMesh(positions, indices, firstCap[0], firstCap[1], halfWidth);
    appendCircleMesh(positions, indices, lastCap[0], lastCap[1], halfWidth);
  } else {
    appendCircleMesh(positions, indices, points[0], points[1], halfWidth);
  }
}

function addSolidMesh(layer: Container, positions: number[], indices: number[], color: number) {
  if (positions.length < 6 || indices.length < 3) return 0;
  const geometry = new MeshGeometry({
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    shrinkBuffersToFit: true,
  });
  const mesh = new Mesh({ geometry, texture: Texture.WHITE, tint: color });
  layer.addChild(mesh);
  return positions.length / 2;
}

function addLineMesh(
  layer: Container,
  paths: number[][],
  color: number,
  strokeWidth: number,
  drawCaps = true,
) {
  const positions: number[] = [];
  const indices: number[] = [];
  paths.forEach((points) => appendLinePathMesh(positions, indices, points, strokeWidth, drawCaps));
  return addSolidMesh(layer, positions, indices, color);
}

function addEnvelopeFillMesh(layer: Container, envelope: WaveformEnvelopeMesh, color: number) {
  if (envelope.xs.length < 2) return 0;
  const positions: number[] = [];
  const indices: number[] = [];
  envelope.xs.forEach((x, pointIdx) => {
    positions.push(x, envelope.tops[pointIdx], x, envelope.bottoms[pointIdx]);
    if (pointIdx < envelope.xs.length - 1) {
      const base = pointIdx * 2;
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }
  });
  return addSolidMesh(layer, positions, indices, color);
}

function addEnvelopeBorderMesh(
  layer: Container,
  envelope: WaveformEnvelopeMesh,
  color: number,
  strokeWidth: number,
) {
  const last = envelope.xs.length - 1;
  if (last < 1) return 0;
  const topPath: number[] = [];
  const bottomPath: number[] = [];
  envelope.xs.forEach((x, pointIdx) => {
    topPath.push(x, envelope.tops[pointIdx]);
    bottomPath.push(x, envelope.bottoms[pointIdx]);
  });
  return addLineMesh(layer, [topPath, bottomPath], color, strokeWidth, false);
}

export function destroyPixiChildren(layer: Container) {
  const destroyTree = (node: Container) => {
    node.removeChildren().forEach(destroyTree);
    const geometry = node instanceof Mesh ? node.geometry : null;
    node.destroy();
    geometry?.destroy(true);
  };
  layer.removeChildren().forEach(destroyTree);
}

export function renderWaveformTiles({
  layer,
  tiles,
  metadata,
  y,
  height,
  startSec,
  pxPerSec,
  width,
  ampRange,
  color,
  clampValues,
  needLineBorder,
  needEnvelopeBorder,
  lineWidth = WAV_LINE_WIDTH,
  borderWidth = WAV_BORDER_WIDTH,
}: WaveformRenderOptions) {
  if (tiles.length === 0 || pxPerSec <= 0 || width <= 0 || height <= 0) return 0;
  let numVertices = 0;
  const toY = (value: number) => {
    const normalizedValue = clampValues ? clamp(value, -1, 1) : value;
    return (
      y + ((ampRange[1] - normalizedValue) / Math.max(ampRange[1] - ampRange[0], 1e-8)) * height
    );
  };
  const toX = (sampleIdx: number) => (sampleIdx / metadata.sampleRate - startSec) * pxPerSec;
  const visibleStartSampleIdx = Math.max(startSec * metadata.sampleRate, 0);
  const visibleEndSampleIdx = Math.min(
    (startSec + width / pxPerSec) * metadata.sampleRate,
    metadata.numSamples,
  );
  if (visibleEndSampleIdx <= visibleStartSampleIdx) return 0;
  const getVisibleBinRange = (tile: WaveformTile, numOverscanBins: number) => {
    const tileFirstSampleIdx = tile.tileIdx * metadata.numWaveformTileBins * tile.samplesPerBin;
    const firstBinIdx = Math.max(
      Math.floor((visibleStartSampleIdx - tileFirstSampleIdx) / tile.samplesPerBin) -
        numOverscanBins,
      0,
    );
    const lastBinIdx = Math.min(
      Math.ceil((visibleEndSampleIdx - tileFirstSampleIdx) / tile.samplesPerBin) + numOverscanBins,
      tile.numBins,
    );
    return [firstBinIdx, Math.max(firstBinIdx, lastBinIdx)] as const;
  };

  type WaveformBin = {
    firstSampleIdx: number;
    lastSampleIdx: number;
    centerSampleIdx: number;
    min: number;
    max: number;
    representative: number;
  };
  const getBins = (segment: WaveformTile[], numOverscanBins: number) => {
    const bins: WaveformBin[] = [];
    segment.forEach((tile) => {
      const tileFirstSampleIdx = tile.tileIdx * metadata.numWaveformTileBins * tile.samplesPerBin;
      const [firstBinIdx, lastBinIdx] = getVisibleBinRange(tile, numOverscanBins);
      for (let binIdx = firstBinIdx; binIdx < lastBinIdx; binIdx += 1) {
        const firstSampleIdx = tileFirstSampleIdx + binIdx * tile.samplesPerBin;
        const lastSampleIdx = Math.min(firstSampleIdx + tile.samplesPerBin, metadata.numSamples);
        bins.push({
          firstSampleIdx,
          lastSampleIdx,
          centerSampleIdx: firstSampleIdx + (lastSampleIdx - firstSampleIdx) * 0.5,
          min: tile.min[binIdx],
          max: tile.max[binIdx],
          representative: tile.representative[binIdx],
        });
      }
    });
    return bins;
  };
  const drawLine = (points: number[], strokeColor: number, strokeWidth: number) => {
    numVertices += addLineMesh(layer, [points], strokeColor, strokeWidth);
  };
  const drawEnvelope = (envelope: WaveformEnvelopeMesh, fillColor: number, drawBorder: boolean) => {
    if (drawBorder) {
      numVertices += addEnvelopeBorderMesh(layer, envelope, WAV_BORDER_COLOR, borderWidth * 2);
    }
    numVertices += addEnvelopeFillMesh(layer, envelope, fillColor);
  };
  const contiguousSegments: WaveformTile[][] = [];
  tiles.forEach((tile) => {
    const segment = contiguousSegments[contiguousSegments.length - 1];
    if (!segment || segment[segment.length - 1].tileIdx + 1 !== tile.tileIdx) {
      contiguousSegments.push([tile]);
    } else {
      segment.push(tile);
    }
  });

  const samplesPerBin = tiles[0].samplesPerBin;
  if (samplesPerBin === 1) {
    contiguousSegments.forEach((segment) => {
      const linePoints = getBins(segment, 1).flatMap(({ firstSampleIdx, representative }) => [
        toX(firstSampleIdx),
        toY(representative),
      ]);
      if (needLineBorder) {
        drawLine(linePoints, WAV_BORDER_COLOR, lineWidth + borderWidth * 2);
      }
      drawLine(linePoints, color, lineWidth);
    });
    return numVertices;
  }

  contiguousSegments.forEach((segment) => {
    const bins = getBins(segment, 2);
    if (bins.length === 0) return;

    const linePoints: number[] = [];
    const envelopes: WaveformEnvelopeMesh[] = [];
    let envelopeXs: number[] = [];
    let envelopeTops: number[] = [];
    let envelopeBottoms: number[] = [];
    const finishEnvelope = () => {
      if (envelopeXs.length === 0) return;
      const halfLineWidth = lineWidth * 0.5;
      envelopes.push({
        xs: envelopeXs,
        tops: envelopeTops.map((value) => value - halfLineWidth),
        bottoms: envelopeBottoms.map((value) => value + halfLineWidth),
      });
      envelopeXs = [];
      envelopeTops = [];
      envelopeBottoms = [];
    };

    bins.forEach((bin, binIdx) => {
      const nextBin = bins[Math.min(binIdx + 1, bins.length - 1)];
      const xStart = toX(bin.firstSampleIdx);
      const xMid = toX(bin.centerSampleIdx);
      const sampleY = toY(bin.representative);
      const top = toY(Math.max(bin.max, nextBin.max));
      const bottom = toY(Math.min(bin.min, nextBin.min));
      const previousY = binIdx > 0 ? toY(bins[binIdx - 1].representative) : sampleY;

      if (bottom - top > lineWidth * 0.5) {
        if (envelopeXs.length === 0) {
          envelopeXs.push(xStart);
          envelopeTops.push(previousY);
          envelopeBottoms.push(previousY);
          linePoints.push(xMid, sampleY);
        }

        envelopeXs.push(xMid);
        envelopeTops.push(top);
        envelopeBottoms.push(bottom);
        linePoints.push(xMid, (top + bottom) * 0.5);
      } else {
        if (envelopeXs.length > 0) {
          envelopeXs.push(xStart);
          envelopeTops.push(sampleY);
          envelopeBottoms.push(sampleY);
          finishEnvelope();
          linePoints.push(xStart, previousY);
        }

        linePoints.push(xMid, (top + bottom) * 0.5);
      }
    });

    if (envelopeXs.length > 0) {
      const lastBin = bins[bins.length - 1];
      const lastY = toY(lastBin.representative);
      envelopeXs.push(toX(lastBin.lastSampleIdx));
      envelopeTops.push(lastY);
      envelopeBottoms.push(lastY);
      finishEnvelope();
      linePoints.push(toX(lastBin.centerSampleIdx), lastY);
    }

    if (needLineBorder) {
      drawLine(linePoints, WAV_BORDER_COLOR, lineWidth + borderWidth * 2);
    }
    drawLine(linePoints, color, lineWidth);
    envelopes.forEach((envelope) => drawEnvelope(envelope, color, needEnvelopeBorder));
  });
  return numVertices;
}
