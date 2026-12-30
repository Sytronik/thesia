import { channelKey } from "../../modules/renderMetadata";
import { staleChannels } from "../../modules/renderMetadata";
import { collectWaveformTiles, drawWaveformRow } from "../../modules/waveformRow";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Application, Container, Graphics } from "pixi.js";
import useEvent from "react-use-event-hook";

import type { AudioRenderMetadata } from "../../api/host";
import type { WaveformTile } from "../../api/tiles";
import { DevicePixelRatioContext, useTileHost } from "../../contexts";
import { WaveformTileCache } from "@thesia/viewer/lib/audio-render-tiles";
import {
  destroyPixiChildren,
  waveformKey,
  waveformLevel,
} from "@thesia/viewer/lib/waveform-renderer";

const WAVEFORM_TILE_BUDGET_BYTES = 8 * 1024 * 1024;
const OVERVIEW_CH_GAP_HEIGHT = 1;
const OVERVIEW_GAIN_HEIGHT_RATIO = 0.2;
const OVERVIEW_LINE_WIDTH = 1;
const LIMITER_GAIN_COLOR = 0xda972e;
const OUT_TRACK_COLOR = 0x000000;
const OUT_TRACK_ALPHA = 0.2;

type Props = {
  trackId: number | null;
  channels: TrackChannels;
  maxTrackSec: number;
  metadata: import("../../modules/renderMetadata").MetadataMap;
  audioRevision: number;
  className: string;
};

type OverviewRow = {
  rowKey: string;
  metadata: AudioRenderMetadata;
  tiles: WaveformTile[];
  y: number;
  height: number;
  trackWidth: number;
};

function calcAmpRange(rows: OverviewRow[]): [number, number] {
  let min = -1;
  let max = 1;
  rows.forEach(({ tiles }) => {
    tiles.forEach((tile) => {
      for (let binIdx = 0; binIdx < tile.numBins; binIdx += 1) {
        min = Math.min(min, tile.min[binIdx]);
        max = Math.max(max, tile.max[binIdx]);
      }
    });
  });
  return [min, max];
}

function calcLimiterGainEnvelopes(
  gainSeq: Float32Array,
  width: number,
  height: number,
  gainRange: [number, number],
) {
  if (gainSeq.length === 0 || width <= 0 || height <= 0) return [];
  const xScale = width / gainSeq.length;
  const idxToX = (gainIdx: number) => gainIdx * xScale;
  const yScale = -height / Math.max(gainRange[1] - gainRange[0], 1e-8);
  const yOffset = -gainRange[1] * yScale;
  const gainToY = (value: number) => value * yScale + yOffset;
  const yUnityGain = gainToY(gainRange[1]);
  const envelopes: [number, number][][] = [];
  let current: [number, number][] = [];
  let gainIdx = 0;

  while (gainIdx < gainSeq.length) {
    const x = idxToX(gainIdx);
    const xFloor = Math.floor(x);
    const xMid = xFloor + 0.5;
    let endGainIdx = gainIdx;
    let nextGainIdx = gainSeq.length;
    while (endGainIdx < gainSeq.length) {
      const x2Floor = Math.floor(idxToX(endGainIdx));
      if (x2Floor > xFloor && nextGainIdx === gainSeq.length) nextGainIdx = endGainIdx;
      if (x2Floor > xFloor + 1) break;
      endGainIdx += 1;
    }
    if (endGainIdx === gainIdx) endGainIdx = Math.min(gainIdx + 1, gainSeq.length);

    let minGain = Infinity;
    for (let sampleIdx = gainIdx; sampleIdx < endGainIdx; sampleIdx += 1) {
      minGain = Math.min(minGain, gainSeq[sampleIdx]);
    }
    const bottom = gainToY(minGain);
    if (bottom > yUnityGain) {
      if (current.length === 0) current.push([xFloor, yUnityGain]);
      current.push([xMid, bottom]);
    } else if (current.length > 0) {
      current.push([xFloor, yUnityGain]);
      envelopes.push(current);
      current = [];
    }
    gainIdx = nextGainIdx;
  }

  if (current.length > 0) {
    const lastX = idxToX(gainSeq.length - 1);
    current.push([Math.floor(lastX) + 1, gainToY(gainSeq[gainSeq.length - 1])]);
    envelopes.push(current);
  }
  return envelopes;
}

function addFilledPath(layer: Container, points: [number, number][], color: number) {
  if (points.length < 2) return;
  const graphic = new Graphics();
  points.forEach(([x, y], pointIdx) => {
    if (pointIdx === 0) graphic.moveTo(x, y);
    else graphic.lineTo(x, y);
  });
  graphic.closePath().fill({ color });
  layer.addChild(graphic);
}

function drawLimiterGain(
  layer: Container,
  gainSeq: Float32Array,
  width: number,
  height: number,
  yAbove: number,
  yBelow: number,
) {
  calcLimiterGainEnvelopes(gainSeq, width, height, [0.5, 1]).forEach((envelope) => {
    addFilledPath(
      layer,
      envelope.map(([x, y]) => [x, y + yAbove]),
      LIMITER_GAIN_COLOR,
    );
    addFilledPath(
      layer,
      envelope.map(([x, y]) => [x, yBelow + height - y]),
      LIMITER_GAIN_COLOR,
    );
  });
}

function OverviewWaveformViewport({
  trackId,
  channels,
  maxTrackSec,
  metadata,
  audioRevision,
  className,
}: Props) {
  const devicePixelRatio = useContext(DevicePixelRatioContext);
  const tileHost = useTileHost();
  const host = useRef<HTMLDivElement>(null);
  const app = useRef<Application | null>(null);
  const layer = useRef<Container | null>(null);
  const waveformTiles = useRef(new WaveformTileCache(WAVEFORM_TILE_BUDGET_BYTES));
  const pending = useRef(new Set<string>());
  const metadataRef = useRef(new Map<string, AudioRenderMetadata>());
  const tileRequestRevision = useRef(0);
  const limiterGainSeqRef = useRef<Float32Array | null>(null);
  const prevBounds = useRef<{ width: number; height: number } | null>(null);
  const lastRenderedTrackKey = useRef<string | null>(null);
  const lastRenderedBounds = useRef<{ width: number; height: number } | null>(null);
  const [sceneRevision, setSceneRevision] = useState(0);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [limiterRevision, setLimiterRevision] = useState(0);

  const syncBounds = useEvent(() => {
    const node = host.current;
    const pixi = app.current;
    const waveformLayer = layer.current;
    if (!node || !pixi) return;
    const width = node.clientWidth;
    const height = node.clientHeight;
    if (width <= 0 || height <= 0) return;
    if (prevBounds.current?.width !== width || prevBounds.current?.height !== height) {
      pixi.renderer.resize(width, height, devicePixelRatio);
      prevBounds.current = { width, height };
      if (waveformLayer && waveformLayer.children.length > 0 && lastRenderedBounds.current) {
        waveformLayer.scale.set(
          width / Math.max(lastRenderedBounds.current.width, 1),
          height / Math.max(lastRenderedBounds.current.height, 1),
        );
        pixi.render();
      }
    }
  });

  useEffect(() => {
    let disposed = false;
    const pixi = new Application();
    const tiles = waveformTiles.current;
    const requests = pending.current;
    const initReady = pixi
      .init({
        width: 1,
        height: 1,
        preference: "webgl",
        preferWebGLVersion: 2,
        antialias: true,
        autoDensity: true,
        resolution: devicePixelRatio,
        backgroundAlpha: 0,
        autoStart: false,
      })
      .then(
        () => true,
        (error) => {
          console.error("Failed to initialize overview PIXI renderer", error);
          return false;
        },
      );
    void initReady.then((initialized) => {
      if (!initialized || disposed || !host.current) {
        return;
      }
      const waveformLayer = new Container();
      pixi.stage.addChild(waveformLayer);
      host.current.appendChild(pixi.canvas);
      app.current = pixi;
      layer.current = waveformLayer;
      prevBounds.current = null;
      syncBounds();
      setSceneRevision((value) => value + 1);
    });
    return () => {
      disposed = true;
      tileRequestRevision.current += 1;
      tiles.clear();
      requests.clear();
      if (app.current === pixi) {
        if (layer.current) destroyPixiChildren(layer.current);
        app.current = null;
        layer.current = null;
      }
      void initReady.then((initialized) => {
        if (initialized) {
          pixi.destroy({ removeView: true }, { children: true });
        }
      });
    };
  }, [devicePixelRatio, syncBounds]);

  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const resizeObserver = new ResizeObserver(() => {
      syncBounds();
      setLayoutRevision((value) => value + 1);
    });
    resizeObserver.observe(node);
    return () => resizeObserver.disconnect();
  }, [syncBounds]);

  useLayoutEffect(() => {
    const { waveform } = staleChannels(metadataRef.current, metadata);
    if (waveform.size) waveformTiles.current.invalidate(waveform);
    metadataRef.current = metadata;
  }, [metadata]);

  useLayoutEffect(() => {
    let cancelled = false;
    limiterGainSeqRef.current = null;
    if (trackId !== null) {
      void tileHost
        .getLimiterGainEnvelope?.(trackId)
        .then((value) => {
          if (cancelled) return;
          limiterGainSeqRef.current = value;
          setLimiterRevision((v) => v + 1);
        })
        .catch((error) => console.error("Failed to fetch limiter envelope", error));
    }
    return () => {
      cancelled = true;
    };
  }, [tileHost, trackId, audioRevision]);

  const onTileReady = useEvent((requestedTrackId: number) => {
    if (requestedTrackId === trackId) setSceneRevision((revision) => revision + 1);
  });

  const requestWaveformTile = useEvent(
    (
      rowKey: string,
      channelIdx: number,
      rowMetadata: AudioRenderMetadata,
      level: number,
      tileIdx: number,
    ) => {
      if (trackId === null) return;
      const key = waveformKey(rowKey, rowMetadata.waveformRevision, level, tileIdx);
      if (waveformTiles.current.get(key) || pending.current.has(key)) return;
      pending.current.add(key);
      const requestRevision = tileRequestRevision.current;
      void tileHost
        .getWaveformTile({ trackId, channelIdx, level, tileIdx })
        .then((tile) => {
          if (!tile || requestRevision !== tileRequestRevision.current) return;
          if (metadataRef.current.get(rowKey)?.waveformRevision !== tile.revision) return;
          waveformTiles.current.set(key, tile);
          onTileReady(trackId);
        })
        .catch((error) => console.error("Failed to fetch overview waveform tile", error))
        .finally(() => pending.current.delete(key));
    },
  );

  const redraw = useEvent(() => {
    const pixi = app.current;
    const waveformLayer = layer.current;
    const node = host.current;
    if (!pixi || !waveformLayer || !node) return;
    syncBounds();
    const width = node.clientWidth;
    const height = node.clientHeight;
    if (
      trackId === null ||
      channels.length === 0 ||
      width <= 0 ||
      height <= 0 ||
      maxTrackSec <= 0
    ) {
      waveformLayer.scale.set(1, 1);
      destroyPixiChildren(waveformLayer);
      lastRenderedTrackKey.current = null;
      lastRenderedBounds.current = null;
      pixi.render();
      return;
    }

    const renderTrackKey = `${trackId}:${audioRevision}:${channels.length}`;
    const pxPerSec = width / Math.max(maxTrackSec, 1e-8);
    const gap = OVERVIEW_CH_GAP_HEIGHT;
    const chHeight = (height - gap * Math.max(channels.length - 1, 0)) / channels.length;
    const gainSeq = limiterGainSeqRef.current;
    const gainHeight = gainSeq ? chHeight * OVERVIEW_GAIN_HEIGHT_RATIO : 0;
    const waveformHeight = chHeight - 2 * gainHeight;
    const rows: OverviewRow[] = [];
    let hasMissingTiles = false;

    channels.forEach((source, channelIdx) => {
      const rowKey = channelKey(source);
      const rowMetadata = metadata.get(rowKey);
      if (!rowMetadata) return;
      const level = waveformLevel(rowMetadata.sampleRate, pxPerSec, devicePixelRatio);
      const tiles = collectWaveformTiles({
        cache: waveformTiles.current,
        rowKey,
        metadata: rowMetadata,
        level,
        startSec: 0,
        endSec: maxTrackSec,
        requestMissing: (_key, tileIdx) => {
          requestWaveformTile(rowKey, channelIdx, rowMetadata, level, tileIdx);
          hasMissingTiles = true;
        },
      });
      rows.push({
        rowKey,
        metadata: rowMetadata,
        tiles,
        y: channelIdx * (chHeight + gap) + gainHeight,
        height: waveformHeight,
        trackWidth: Math.min(rowMetadata.durationSec * pxPerSec, width),
      });
    });

    if (
      hasMissingTiles &&
      waveformLayer.children.length > 0 &&
      lastRenderedTrackKey.current === renderTrackKey &&
      lastRenderedBounds.current
    ) {
      waveformLayer.scale.set(
        width / Math.max(lastRenderedBounds.current.width, 1),
        height / Math.max(lastRenderedBounds.current.height, 1),
      );
      pixi.render();
      return;
    }

    waveformLayer.scale.set(1, 1);
    destroyPixiChildren(waveformLayer);
    const ampRange = calcAmpRange(rows);
    rows.forEach((row) => {
      if (gainSeq && gainHeight > 0) {
        drawLimiterGain(
          waveformLayer,
          gainSeq,
          row.trackWidth,
          gainHeight,
          row.y - gainHeight,
          row.y + waveformHeight,
        );
      }
      drawWaveformRow({
        layer: waveformLayer,
        tiles: row.tiles,
        metadata: row.metadata,
        y: row.y,
        height: row.height,
        startSec: 0,
        pxPerSec,
        width,
        ampRange,
        needLineBorder: false,
        lineWidth: OVERVIEW_LINE_WIDTH,
      });
    });

    const trackWidth = rows.reduce((max, row) => Math.max(max, row.trackWidth), 0);
    if (trackWidth < width) {
      waveformLayer.addChild(
        new Graphics()
          .rect(trackWidth, 0, width - trackWidth, height)
          .fill({ color: OUT_TRACK_COLOR, alpha: OUT_TRACK_ALPHA }),
      );
    }
    lastRenderedTrackKey.current = renderTrackKey;
    lastRenderedBounds.current = { width, height };
    pixi.render();
  });

  useLayoutEffect(redraw, [
    devicePixelRatio,
    channels,
    audioRevision,
    layoutRevision,
    limiterRevision,
    maxTrackSec,
    metadata,
    redraw,
    sceneRevision,
    syncBounds,
    trackId,
  ]);

  return <div ref={host} className={className} />;
}

export default OverviewWaveformViewport;
