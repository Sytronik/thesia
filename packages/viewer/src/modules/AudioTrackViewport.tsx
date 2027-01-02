import { staleChannels } from "./renderMetadata";
import { collectWaveformTiles, drawWaveformRow } from "./waveformRow";
import { HEADER_HEIGHT, drawLoadingIndicators, drawPlayhead } from "./viewportOverlays";
import { WaveformTransitions } from "./waveformTransitions";
import { createRowLayer, drawSpectrogram, dimSpectrogram } from "./spectrogramScene";
import { acceptTile, TileQueue } from "./tileRequests";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Application, Container, Graphics, Rectangle, type Texture } from "pixi.js";
import useEvent from "react-use-event-hook";

import type { AudioRenderMetadata, FreqScale } from "../api/host";
import WasmAPI from "../api/wasm-wrapper";
import { DevicePixelRatioContext, useTileHost } from "../contexts";
import { GpuTextureCache, WaveformTileCache } from "../lib/audio-render-tiles";
import { clamp, destroyPixiChildren, waveformLevel } from "../lib/waveform-renderer";
import { VERTICAL_AXIS_PADDING } from "../prototypes/constants/tracks";
import NumericText from "./NumericText";
import styles from "./AudioTrackViewport.module.scss";

const GPU_TEXTURE_BUDGET_BYTES = 128 * 1024 * 1024;
const WAVEFORM_TILE_BUDGET_BYTES = 32 * 1024 * 1024;
const LOADING_INDICATOR_DELAY_MS = 500;
export type AudioTrackViewportRow = {
  rowKey: string;
  trackId: number;
  channelIdx: number;
  top: number;
  hidden: boolean;
};

export type AudioTrackViewportRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type Props = {
  rows: AudioTrackViewportRow[];
  getViewportRect: () => AudioTrackViewportRect | null;
  width: number;
  rowHeight: number;
  imageHeight: number;
  getScrollTop: () => number;
  startSec: number;
  pxPerSec: number;
  maxTrackHz: number;
  freqScale: FreqScale;
  hzRange: [number, number];
  ampRange: [number, number];
  blend: number;
  selectedTrackIds: number[];
  isLoading: boolean;
  isPlaying: boolean;
  getPlayheadSec: () => number | null;
  registerRenderRequest: (requestRender: (() => void) | null) => void;
  metadata: Map<string, AudioRenderMetadata>;
  layoutRevision: number;
  onFirstRender?: () => void;
};

type TooltipInfo = { left: number; top: number; lines: string[] };
function AudioTrackViewport(props: Props) {
  const {
    rows,
    getViewportRect,
    width,
    rowHeight,
    imageHeight,
    getScrollTop,
    startSec,
    pxPerSec,
    maxTrackHz,
    freqScale,
    hzRange,
    ampRange,
    blend,
    isLoading,
    isPlaying,
    registerRenderRequest,
    metadata,
    layoutRevision,
  } = props;
  const backend = useTileHost();
  const rowOverscan = backend.maxNumConcurrentTiles ? 0 : rowHeight;
  const tilePadding = backend.maxNumConcurrentTiles ? 0 : 1;
  const devicePixelRatio = useContext(DevicePixelRatioContext);
  const host = useRef<HTMLDivElement>(null);
  const app = useRef<Application | null>(null);
  const rowLayer = useRef<Container | null>(null);
  const loadingLayer = useRef<Graphics | null>(null);
  const playheadLayer = useRef<Graphics | null>(null);
  const textureCache = useRef(new GpuTextureCache(GPU_TEXTURE_BUDGET_BYTES));
  const waveformTiles = useRef(new WaveformTileCache(WAVEFORM_TILE_BUDGET_BYTES));
  const transitions = useRef(new WaveformTransitions());
  const waveformCompositeTextures = useRef(new Set<Texture>());
  const prevBounds = useRef<{ width: number; height: number } | null>(null);
  const metadataRef = useRef(new Map<string, AudioRenderMetadata>());
  const tileRequestRevision = useRef(0);
  const renderRequestId = useRef<number | null>(null);
  const renderFrameRef = useRef<FrameRequestCallback | null>(null);
  const latestProps = useRef(props);
  const visibleRowsKey = useRef("");
  const visibleTileKeys = useRef(new Set<string>());
  const queuedTiles = useRef(new TileQueue());
  const hasTile = useRef(false);
  const firstRenderReported = useRef(false);
  const [sceneRevision, setSceneRevision] = useState(0);
  const [tooltip, setTooltip] = useState<TooltipInfo | null>(null);
  const [showLoadingIndicator, setShowLoadingIndicator] = useState(false);

  useLayoutEffect(() => {
    latestProps.current = props;
  }, [props]);
  useLayoutEffect(() => {
    const { waveform, spectrogram } = staleChannels(metadataRef.current, metadata);
    if (waveform.size) {
      waveformTiles.current.invalidate(waveform);
      transitions.current.reset();
    }
    if (spectrogram.size) textureCache.current.invalidate(spectrogram);
    if (waveform.size || spectrogram.size) queuedTiles.current.clear();
    metadataRef.current = metadata;
  }, [metadata]);
  useEffect(() => {
    const timeout = window.setTimeout(
      () => setShowLoadingIndicator(isLoading),
      isLoading ? LOADING_INDICATOR_DELAY_MS : 0,
    );
    return () => window.clearTimeout(timeout);
  }, [isLoading]);

  const syncBounds = useEvent(() => {
    const rect = getViewportRect();
    const node = host.current;
    const pixi = app.current;
    if (!rect || !node) {
      if (node) node.style.display = "none";
      return;
    }
    if (rect.width <= 0 || rect.height <= 0) {
      node.style.display = "none";
      return;
    }
    node.style.display = "block";
    node.style.left = `${rect.left}px`;
    node.style.top = `${rect.top}px`;
    node.style.width = `${rect.width}px`;
    node.style.height = `${rect.height}px`;
    if (!pixi) return;
    if (prevBounds.current?.width !== rect.width || prevBounds.current?.height !== rect.height) {
      pixi.renderer.resize(rect.width, rect.height, devicePixelRatio);
      prevBounds.current = { width: rect.width, height: rect.height };
    }
  });

  useEffect(() => {
    let disposed = false;
    const pixi = new Application();
    const textures = textureCache.current;
    const wavTiles = waveformTiles.current;
    const visibleKeys = visibleTileKeys.current;
    const tileQueue = queuedTiles.current;
    const compositeTextures = waveformCompositeTextures.current;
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
          console.error("Failed to initialize audio track PIXI renderer", error);
          return false;
        },
      );
    void initReady.then((initialized) => {
      if (!initialized || disposed || !host.current) {
        return;
      }
      const rowsContainer = new Container();
      const loading = new Graphics();
      const playhead = new Graphics();
      pixi.stage.addChild(rowsContainer, loading, playhead);
      host.current.appendChild(pixi.canvas);
      app.current = pixi;
      rowLayer.current = rowsContainer;
      loadingLayer.current = loading;
      playheadLayer.current = playhead;
      prevBounds.current = null;
      syncBounds();
      setSceneRevision((value) => value + 1);
    });
    return () => {
      disposed = true;
      tileRequestRevision.current += 1;
      visibleKeys.clear();
      tileQueue.clear();
      textures.clear();
      wavTiles.clear();
      if (app.current === pixi) {
        compositeTextures.forEach((texture) => texture.destroy(true));
        compositeTextures.clear();
        if (rowLayer.current) destroyPixiChildren(rowLayer.current);
        app.current = null;
        rowLayer.current = null;
        loadingLayer.current = null;
        playheadLayer.current = null;
      }
      void initReady.then((initialized) => {
        if (initialized) {
          pixi.destroy({ removeView: true }, { children: true });
        }
      });
      textures.destroyRetired();
    };
  }, [devicePixelRatio, syncBounds]);

  const queueTile = useEvent((key: string, loadTile: () => Promise<boolean>) => {
    queuedTiles.current.enqueue(key, loadTile, backend.maxNumConcurrentTiles, (loadedKey) => {
      if (visibleTileKeys.current.has(loadedKey)) setSceneRevision((revision) => revision + 1);
    });
  });

  const requestWaveformTile = useEvent(
    (
      key: string,
      { trackId, channelIdx, rowKey }: AudioTrackViewportRow,
      revision: number,
      level: number,
      tileIdx: number,
    ) => {
      queueTile(key, async () => {
        const requestRevision = tileRequestRevision.current;
        const tile = await backend.getWaveformTile({ trackId, channelIdx, level, tileIdx });
        if (
          !acceptTile(
            tile,
            requestRevision,
            tileRequestRevision.current,
            revision,
            metadataRef.current.get(rowKey)?.waveformRevision,
          )
        )
          return false;
        waveformTiles.current.set(key, tile);
        return true;
      });
    },
  );

  const requestSpectrogramTile = useEvent(
    (
      key: string,
      { trackId, channelIdx, rowKey }: AudioTrackViewportRow,
      revision: number,
      levelX: number,
      levelY: number,
      tileXIdx: number,
      tileYIdx: number,
    ) => {
      queueTile(key, async () => {
        const requestRevision = tileRequestRevision.current;
        const tile = await backend.getSpectrogramTile({
          trackId,
          channelIdx,
          levelX,
          levelY,
          tileXIdx,
          tileYIdx,
        });
        if (
          !acceptTile(
            tile,
            requestRevision,
            tileRequestRevision.current,
            revision,
            metadataRef.current.get(rowKey)?.spectrogramRevision,
          )
        )
          return false;
        textureCache.current.set(key, tile);
        return true;
      });
    },
  );

  const getVisibleRowsKey = useEvent(() => {
    const rect = getViewportRect();
    if (!rect) return "";
    const scrollTop = getScrollTop();
    return rows
      .filter((row) => {
        const rowY = HEADER_HEIGHT + row.top - scrollTop + VERTICAL_AXIS_PADDING;
        return (
          !row.hidden && rowY + imageHeight >= -rowOverscan && rowY <= rect.height + rowOverscan
        );
      })
      .map(({ rowKey }) => rowKey)
      .join(",");
  });

  const destroyWaveformCompositeTextures = useEvent(() => {
    waveformCompositeTextures.current.forEach((texture) => texture.destroy(true));
    waveformCompositeTextures.current.clear();
  });

  const redrawRows = useEvent(() => {
    // Rebuild the queue for the new viewport while allowing in-flight tiles to finish.
    visibleTileKeys.current.clear();
    queuedTiles.current.clear();
    const pixi = app.current;
    const layer = rowLayer.current;
    const rect = getViewportRect();
    if (!pixi || !layer || !rect) return;
    destroyWaveformCompositeTextures();
    destroyPixiChildren(layer);
    transitions.current.clearSprites();
    textureCache.current.destroyRetired();
    const scrollTop = getScrollTop();
    layer.y = HEADER_HEIGHT - scrollTop;
    rows.forEach((row) => {
      const rowY = row.top + VERTICAL_AXIS_PADDING;
      const viewportRowY = HEADER_HEIGHT + rowY - scrollTop;
      if (
        row.hidden ||
        viewportRowY + imageHeight < -rowOverscan ||
        viewportRowY > rect.height + rowOverscan
      )
        return;
      const rowMetadata = metadata.get(row.rowKey);
      if (!rowMetadata) return;
      const trackStartX = clamp(-startSec * pxPerSec, 0, width);
      const trackEndX = clamp((rowMetadata.durationSec - startSec) * pxPerSec, 0, width);
      const trackVisibleWidth = Math.max(trackEndX - trackStartX, 0);
      if (trackVisibleWidth <= 0) return;
      const rowContainer = createRowLayer(layer, trackStartX, rowY, trackVisibleWidth, imageHeight);
      drawSpectrogram(rowContainer, row, rowMetadata, rowY, {
        blend,
        maxTrackHz,
        hzRange,
        pxPerSec,
        startSec,
        freqScale,
        imageHeight,
        width,
        tilePadding,
        visibleTileKeys: visibleTileKeys.current,
        textureCache: textureCache.current,
        requestSpectrogramTile,
        onTile: () => {
          hasTile.current = true;
        },
      });
      dimSpectrogram(rowContainer, blend, trackStartX, rowY, trackVisibleWidth, imageHeight);
      const wavAlpha = blend < 0.5 ? 1 : Math.max(2 - 2 * blend, 0);
      if (wavAlpha <= 0) return;
      const renderWaveformTexture = (level: number, requestMissingTiles: boolean) => {
        const wavLayer = new Container();
        const loadedTiles = collectWaveformTiles({
          cache: waveformTiles.current,
          rowKey: row.rowKey,
          metadata: rowMetadata,
          level,
          startSec,
          endSec: startSec + width / pxPerSec,
          padding: tilePadding,
          visibleKeys: visibleTileKeys.current,
          requestMissing: requestMissingTiles
            ? (key, tileIdx) =>
                requestWaveformTile(key, row, rowMetadata.waveformRevision, level, tileIdx)
            : undefined,
        });
        if (loadedTiles.length === 0) return null;
        hasTile.current = true;
        drawWaveformRow({
          layer: wavLayer,
          tiles: loadedTiles,
          metadata: rowMetadata,
          y: rowY,
          height: imageHeight,
          startSec,
          pxPerSec,
          width,
          ampRange,
          needLineBorder: true,
        });
        if (wavLayer.children.length === 0) return null;
        const texture = pixi.renderer.generateTexture({
          target: wavLayer,
          frame: new Rectangle(0, rowY, width, imageHeight),
          resolution: devicePixelRatio,
        });
        waveformCompositeTextures.current.add(texture);
        destroyPixiChildren(wavLayer);
        return texture;
      };

      const level = waveformLevel(rowMetadata.sampleRate, pxPerSec, devicePixelRatio);
      transitions.current.draw(
        row.rowKey,
        level,
        rowContainer,
        rowY,
        wavAlpha,
        renderWaveformTexture,
      );
    });
    visibleRowsKey.current = getVisibleRowsKey();
  });

  const renderFrame = useEvent((timestamp: number) => {
    renderRequestId.current = null;
    const pixi = app.current;
    const playhead = playheadLayer.current;
    const current = latestProps.current;
    let hasWaveformFade = false;
    if (pixi && playhead) {
      const currentScrollTop = current.getScrollTop();
      const rowsContainer = rowLayer.current;
      if (rowsContainer) rowsContainer.y = HEADER_HEIGHT - currentScrollTop;
      const nextVisibleRowsKey = getVisibleRowsKey();
      if (nextVisibleRowsKey !== visibleRowsKey.current) redrawRows();
      drawLoadingIndicators(loadingLayer.current, current, showLoadingIndicator, timestamp);
      hasWaveformFade = transitions.current.advance(timestamp);
      drawPlayhead(playhead, current, currentScrollTop);
      pixi.render();
      if (hasTile.current && !firstRenderReported.current && current.onFirstRender) {
        firstRenderReported.current = true;
        current.onFirstRender();
      }
      textureCache.current.releaseUploadedResources();
    }
    if (latestProps.current.isPlaying || showLoadingIndicator || hasWaveformFade) {
      const nextFrame = renderFrameRef.current;
      if (nextFrame) renderRequestId.current = requestAnimationFrame(nextFrame);
    }
  });

  useLayoutEffect(() => {
    renderFrameRef.current = renderFrame;
  }, [renderFrame]);

  const scheduleRender = useEvent(() => {
    if (renderRequestId.current !== null) return;
    renderRequestId.current = requestAnimationFrame(renderFrameRef.current ?? renderFrame);
  });

  useEffect(() => {
    registerRenderRequest(scheduleRender);
    return () => registerRenderRequest(null);
  }, [registerRenderRequest, scheduleRender]);

  useEffect(
    () => () => {
      if (renderRequestId.current !== null) {
        cancelAnimationFrame(renderRequestId.current);
        renderRequestId.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    scheduleRender();
  }, [isPlaying, scheduleRender, showLoadingIndicator]);

  useLayoutEffect(() => {
    const widthChanged = prevBounds.current?.width !== width;
    syncBounds();
    redrawRows();
    // Resizing clears the WebGL buffer. Refill it before the browser paints.
    if (widthChanged && app.current && width > 0) {
      if (renderRequestId.current !== null) cancelAnimationFrame(renderRequestId.current);
      renderFrame(performance.now());
    } else {
      scheduleRender();
    }
  }, [
    ampRange,
    blend,
    devicePixelRatio,
    freqScale,
    hzRange,
    imageHeight,
    layoutRevision,
    maxTrackHz,
    metadata,
    pxPerSec,
    redrawRows,
    renderFrame,
    rowHeight,
    rows,
    scheduleRender,
    sceneRevision,
    startSec,
    syncBounds,
    width,
  ]);

  useEffect(() => {
    const onMouseMove = (event: MouseEvent) => {
      const rect = getViewportRect();
      if (!rect || event.clientX < rect.left || event.clientX > rect.left + width) {
        setTooltip(null);
        return;
      }
      const contentY = event.clientY - rect.top + getScrollTop() - HEADER_HEIGHT;
      const row = rows.find(
        (value) => contentY >= value.top && contentY < value.top + rowHeight && !value.hidden,
      );
      const y = contentY - (row?.top ?? 0) - VERTICAL_AXIS_PADDING;
      if (!row || y < 0 || y > imageHeight) {
        setTooltip(null);
        return;
      }
      const time = clamp(startSec + (event.clientX - rect.left) / pxPerSec, 0, Infinity);
      const hz = WasmAPI.freqPosToHz(freqScale, y, imageHeight, hzRange[0], hzRange[1], maxTrackHz);
      setTooltip({
        left: event.clientX,
        top: event.clientY + 15,
        lines: [`${time.toFixed(3)} sec`, `${hz.toFixed(0)} Hz`],
      });
    };
    document.addEventListener("mousemove", onMouseMove);
    return () => document.removeEventListener("mousemove", onMouseMove);
  }, [
    freqScale,
    getScrollTop,
    getViewportRect,
    hzRange,
    imageHeight,
    maxTrackHz,
    pxPerSec,
    rowHeight,
    rows,
    startSec,
    width,
  ]);

  return (
    <>
      <div ref={host} className={styles.viewport} />
      {tooltip ? (
        <span className={styles.tooltip} style={{ left: tooltip.left, top: tooltip.top }}>
          {tooltip.lines.map((line) => (
            <p key={line}>
              <NumericText>{line}</NumericText>
            </p>
          ))}
        </span>
      ) : null}
    </>
  );
}

export default AudioTrackViewport;
