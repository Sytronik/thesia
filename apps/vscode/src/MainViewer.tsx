import type { ViewerAction } from "@thesia/vscode-protocol";
import { COLORMAP_RGBA8 } from "@thesia/viewer/prototypes/constants/colors";
import { useHotkeys } from "react-hotkeys-hook";
import Overview from "@thesia/viewer/prototypes/Overview/Overview";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import useEvent from "react-use-event-hook";
import { useDevicePixelRatio } from "use-device-pixel-ratio";
import type {
  UserSettings,
  AudioTrack,
  TimelinePosition,
  TrackSummary,
} from "@thesia/viewer/api/host";
import WasmAPI from "@thesia/viewer/api/wasm-wrapper";
import { DevicePixelRatioContext } from "@thesia/viewer/contexts";
import useAxisMarkers from "@thesia/viewer/hooks/useAxisMarkers";
import AxisCanvas from "@thesia/viewer/modules/AxisCanvas";
import AudioTrackViewport from "@thesia/viewer/modules/AudioTrackViewport";
import AmpAxis from "@thesia/viewer/prototypes/MainViewer/AmpAxis";
import FreqAxis from "@thesia/viewer/prototypes/MainViewer/FreqAxis";
import TimeAxis from "@thesia/viewer/prototypes/MainViewer/TimeAxis";
import {
  AMP_BOUNDARIES,
  AMP_TICK_NUM,
  BIG_SHIFT_PX,
  CHANNEL,
  COLORBAR_CANVAS_WIDTH,
  DB_BOUNDARIES,
  DB_CANVAS_WIDTH,
  DB_MARKER_POS,
  DB_TICK_NUM,
  DEFAULT_AMP_RANGE,
  MAX_HEIGHT,
  MAX_PX_PER_SEC,
  MIN_HEIGHT,
  MIN_HZ_RANGE,
  SHIFT_PX,
  FREQ_BOUNDARIES,
  FREQ_TICK_NUM,
  TIME_BOUNDARIES,
  TIME_CANVAS_HEIGHT,
  TIME_TICK_SIZE,
  TINY_MARGIN,
  VERTICAL_AXIS_PADDING,
} from "@thesia/viewer/prototypes/constants/tracks";
import { getViewerWheelAction } from "@thesia/viewer/utils/viewerWheel";
import styles from "./MainViewer.module.scss";

const paletteStops = Array.from({ length: 16 }, (_, index) => {
  const offset = Math.round((index * (COLORMAP_RGBA8.length / 4 - 1)) / 15) * 4;
  return `rgb(${COLORMAP_RGBA8[offset]}, ${COLORMAP_RGBA8[offset + 1]}, ${COLORMAP_RGBA8[offset + 2]})`;
});
const paletteGradient = `linear-gradient(to top, ${paletteStops.join(", ")})`;

type Props = {
  tracks: AudioTrack[];
  userSettings: UserSettings;
  revision: number;
  busy: boolean;
  position: TimelinePosition;
  onPosition: (position: TimelinePosition) => void;
  onRemove: (ids: number[]) => void;
  reloadErrors: Record<number, string>;
  onIgnoreReloadError: (id: number) => void;
  onReload: (ids: number[]) => void;
  getAnalysisBounds: () => Promise<{ min: number | null; max: number | null } | null>;
  getSummary: (id: number) => Promise<TrackSummary | null>;
  onFirstRender: () => void;
};

const HEADER_HEIGHT = TIME_CANVAS_HEIGHT + TINY_MARGIN;
const DEFAULT_ROW_HEIGHT = 250;
const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);

const formatDuration = (duration: number) => {
  const centiseconds = Math.round(duration * 100);
  const minutes = Math.floor(centiseconds / 6000);
  const seconds = ((centiseconds % 6000) / 100).toFixed(2);
  return `${minutes}:${seconds.padStart(5, "0")}`;
};

export default function MainViewer({
  tracks,
  userSettings,
  revision,
  busy,
  position,
  onPosition,
  onRemove,
  onReload,
  reloadErrors,
  onIgnoreReloadError,
  getSummary,
  getAnalysisBounds,
  onFirstRender,
}: Props) {
  const dpr = useDevicePixelRatio({ round: false });
  const scroll = useRef<HTMLDivElement>(null);
  const canvasArea = useRef<HTMLDivElement>(null);
  const legend = useRef<HTMLDivElement>(null);
  const [legendHeight, setLegendHeight] = useState(0);
  const renderRequest = useRef<(() => void) | null>(null);
  const selection = position.selectedTrackIds;
  const order = position.trackOrder;
  const selectionEnd = useRef<number | undefined>(undefined);
  const setSelection = (
    selectedTrackIds: number[],
    selectionAnchorId: number | undefined,
    endId = selectedTrackIds.at(-1),
  ) => {
    selectionEnd.current = endId;
    onPosition({ ...position, selectedTrackIds, selectionAnchorId });
  };
  const setOrder = (trackOrder: number[]) => onPosition({ ...position, trackOrder });
  const [summaries, setSummaries] = useState<{
    revision: number;
    values: ReadonlyMap<number, TrackSummary>;
  }>();
  const orderedTracks = useMemo(() => {
    const byId = new Map(tracks.map((track) => [track.id, track]));
    const ordered = (order ?? []).flatMap((id) => {
      const track = byId.get(id);
      byId.delete(id);
      return track ? [track] : [];
    });
    return [...ordered, ...byId.values()];
  }, [order, tracks]);
  const orderedIds = useMemo(() => orderedTracks.map((track) => track.id), [orderedTracks]);
  const trackIds = useMemo(() => new Set(orderedIds), [orderedIds]);
  const selected = useMemo(
    () => (selection ?? []).filter((id) => trackIds.has(id)),
    [selection, trackIds],
  );
  const selectedIds = useMemo(() => new Set(selected), [selected]);
  const savedAnchor = position.selectionAnchorId;
  const selectionAnchor =
    savedAnchor !== undefined && selectedIds.has(savedAnchor) ? savedAnchor : selected.at(-1);
  const select = (id: number, extend: boolean, toggle: boolean) => {
    if (extend && selectionAnchor !== undefined) {
      const from = orderedIds.indexOf(selectionAnchor);
      const to = orderedIds.indexOf(id);
      setSelection(
        orderedIds.slice(Math.min(from, to), Math.max(from, to) + 1),
        selectionAnchor,
        id,
      );
    } else if (toggle && selectedIds.has(id)) {
      const remaining = selected.filter((value) => value !== id);
      setSelection(remaining, selectionAnchor === id ? remaining.at(-1) : selectionAnchor);
    } else if (toggle) {
      setSelection([...selected, id], id);
    } else {
      setSelection([id], id);
    }
  };
  const draggedTrack = useRef<number | null>(null);
  const moveTrack = (targetId: number) => {
    const sourceId = draggedTrack.current;
    if (sourceId === null || sourceId === targetId) return;
    const destination = orderedIds.indexOf(targetId);
    const reordered = orderedIds.filter((id) => id !== sourceId);
    reordered.splice(destination, 0, sourceId);
    setOrder(reordered);
  };
  const moveSelection = (offset: number) => {
    const ids = [...orderedIds];
    const indices = ids.flatMap((id, index) => (selectedIds.has(id) ? [index] : []));
    if (offset > 0) indices.reverse();
    for (const index of indices) {
      const target = index + offset;
      if (target >= 0 && target < ids.length && !selectedIds.has(ids[target])) {
        [ids[index], ids[target]] = [ids[target], ids[index]];
      }
    }
    setOrder(ids);
  };
  const selectAll = () => setSelection(orderedIds, orderedIds.at(-1));
  const fitTimeline = () => onPosition({ ...position, startSec: 0, zoom: 1 });
  const canModifySelected = selected.length > 0 && !busy;
  const runAction = useEvent((action: ViewerAction) => {
    switch (action) {
      case "selectAll":
        selectAll();
        break;
      case "removeSelected":
        if (canModifySelected) onRemove(selected);
        break;
      case "reloadSelected":
        if (canModifySelected) onReload(selected);
        break;
      case "fitTimeline":
        fitTimeline();
        break;
    }
  });
  useHotkeys("mod+a", selectAll, { enabled: tracks.length > 0, preventDefault: true });
  useHotkeys("delete,backspace", () => runAction("removeSelected"), {
    enabled: canModifySelected,
    preventDefault: true,
  });
  useEffect(() => {
    const listener = (event: Event) => runAction((event as CustomEvent<ViewerAction>).detail);
    window.addEventListener("thesia:action", listener);
    return () => window.removeEventListener("thesia:action", listener);
  }, [runAction]);
  const summaryIds = tracks.map(({ id }) => id).join(",");
  useEffect(() => {
    if (busy || !summaryIds) return;
    let current = true;
    const ids = summaryIds.split(",").map(Number);
    void Promise.all(ids.map(async (id) => [id, await getSummary(id)] as const)).then((entries) => {
      if (!current) return;
      const values = new Map<number, TrackSummary>();
      for (const [id, summary] of entries) {
        if (summary) values.set(id, summary);
      }
      setSummaries({ revision, values });
    });
    return () => {
      current = false;
    };
  }, [busy, getSummary, revision, summaryIds]);

  const [analysisBounds, setAnalysisBounds] = useState<{
    min: number | null;
    max: number | null;
  } | null>(null);
  useEffect(() => {
    if (busy) return;
    let current = true;
    void getAnalysisBounds().then((value) => {
      if (current) setAnalysisBounds(value);
    });
    return () => {
      current = false;
    };
  }, [getAnalysisBounds, revision, busy]);
  const rowHeight = Math.max(MIN_HEIGHT, position.rowHeight ?? DEFAULT_ROW_HEIGHT);
  const [ampRange, setAmpRange] = useState<[number, number]>(DEFAULT_AMP_RANGE);
  const [requestedHzRange, setHzRange] = useState<[number, number]>([0, Infinity]);
  const resetAmpRange = () => setAmpRange(DEFAULT_AMP_RANGE);
  const resetHzRange = () => setHzRange([0, Infinity]);
  const [cursorSec, setCursorSec] = useState<number>();
  const [bounds, setBounds] = useState({ width: 1, revision: 0 });
  const duration = Math.max(0, ...tracks.map((track) => track.duration));
  const maxTrackHz = Math.max(1, ...tracks.map((track) => track.sampleRate / 2));
  const minSpanHz = Math.min(MIN_HZ_RANGE, maxTrackHz);
  const maxHz = Math.max(minSpanHz, Math.min(requestedHzRange[1], maxTrackHz));
  const lowerHz = Math.min(requestedHzRange[0], maxHz - minSpanHz);
  const upperHz = requestedHzRange[1] === Infinity ? Infinity : maxHz;
  const hzRange = useMemo<[number, number]>(() => [lowerHz, upperHz], [lowerHz, upperHz]);
  const rows = useMemo(
    () =>
      orderedTracks
        .flatMap((track) =>
          Array.from({ length: track.channels }, (_, channel) => ({
            channel,
            track,
          })),
        )
        .map(({ track, channel }, index) => ({
          idChStr: `${track.id}_${channel}`,
          trackId: track.id,
          top: index * rowHeight,
          hidden: false,
          track,
          channel,
        })),
    [orderedTracks, rowHeight],
  );

  const overviewTrack =
    orderedTracks.find((track) => track.id === selected.at(-1)) ?? orderedTracks[0];
  const overviewChannels = useMemo(
    () =>
      overviewTrack
        ? Array.from(
            { length: overviewTrack.channels },
            (_, channel) => `${overviewTrack.id}_${channel}`,
          )
        : [],
    [overviewTrack],
  );
  const width = bounds.width;
  const maxZoom = Math.max(1, (MAX_PX_PER_SEC * duration) / width);
  const minVisibleSec = duration / maxZoom;
  const timelineZoom = Math.min(maxZoom, position.zoom);
  const visibleSec = (duration || 1) / timelineZoom;
  const lastStart = Math.max(0, duration - visibleSec);
  const startSec = Math.min(position.startSec, lastStart);
  const pxPerSec = width / visibleSec;
  const markers = useAxisMarkers({
    scaleTable: TIME_TICK_SIZE,
    boundaries: TIME_BOUNDARIES,
    getMarkers: WasmAPI.calcTimeAxisMarkers,
    canvasLength: tracks.length ? width : 0,
    scaleDeterminant: pxPerSec,
    drawOptions: { startSec, endSec: startSec + visibleSec, maxSec: duration || 1 },
  });

  const imageHeight = rowHeight - 2 * VERTICAL_AXIS_PADDING;
  const freqScale = userSettings.specSetting.freqScale;
  const ampDrawOptions = useMemo(() => ({ ampRange }), [ampRange]);
  const freqDrawOptions = useMemo(
    () => ({ maxTrackHz, hzRange, freqScale }),
    [maxTrackHz, hzRange, freqScale],
  );
  const ampMarkers = useAxisMarkers({
    scaleTable: AMP_TICK_NUM,
    boundaries: AMP_BOUNDARIES,
    getMarkers: WasmAPI.calcAmpAxisMarkers,
    canvasLength: imageHeight,
    scaleDeterminant: Math.max(imageHeight, AMP_BOUNDARIES.at(-1) ?? 0),
    drawOptions: ampDrawOptions,
  });
  const freqMarkers = useAxisMarkers({
    scaleTable: FREQ_TICK_NUM,
    boundaries: FREQ_BOUNDARIES,
    getMarkers: WasmAPI.calcFreqAxisMarkers,
    canvasLength: imageHeight,
    scaleDeterminant: Math.max(imageHeight, FREQ_BOUNDARIES.at(-1) ?? 0),
    drawOptions: freqDrawOptions,
  });

  const showColorScale = Boolean(tracks.length && userSettings.blend > 0 && analysisBounds);
  useLayoutEffect(() => {
    const element = legend.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setLegendHeight(Math.max(0, Math.floor(entry.contentRect.height))),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [showColorScale]);
  const legendBarHeight = Math.max(0, legendHeight - 2 * VERTICAL_AXIS_PADDING);
  const mindB = analysisBounds?.min ?? -Infinity;
  const maxdB = analysisBounds?.max ?? -Infinity;
  const dBDrawOptions = useMemo(() => ({ mindB, maxdB }), [mindB, maxdB]);
  const dBMarkers = useAxisMarkers({
    scaleTable: DB_TICK_NUM,
    boundaries: DB_BOUNDARIES,
    getMarkers: WasmAPI.calcDbAxisMarkers,
    canvasLength: showColorScale ? legendBarHeight : 0,
    scaleDeterminant: Math.max(legendBarHeight, DB_BOUNDARIES.at(-1) ?? 0),
    drawOptions: dBDrawOptions,
  });
  const formatdBTooltip = useEvent((axisPosition: number, axisLength: number) => {
    if (!Number.isFinite(mindB) || !Number.isFinite(maxdB)) return "−∞ dB";
    const label = WasmAPI.formatLinearAxisTooltip(
      (offset) => maxdB - (offset / axisLength) * (maxdB - mindB),
      axisPosition,
      axisLength,
      dBMarkers[0],
      6,
    );
    return `${label} dB`;
  });

  const getViewportRect = useEvent(() => {
    const rect = canvasArea.current?.getBoundingClientRect();
    const viewport = scroll.current?.getBoundingClientRect();
    if (!rect || !viewport) return null;
    return { left: rect.left, top: viewport.top, width: rect.width, height: viewport.height };
  });
  const getScrollTop = useEvent(() => scroll.current?.scrollTop ?? 0);
  const registerRenderRequest = useEvent((render: (() => void) | null) => {
    renderRequest.current = render;
  });
  useLayoutEffect(() => {
    const el = canvasArea.current;
    const viewport = scroll.current;
    if (!el || !viewport) return;
    const observer = new ResizeObserver(() => {
      setBounds((previous) => ({
        width: Math.max(1, Math.floor(el.getBoundingClientRect().width)),
        revision: previous.revision + 1,
      }));
    });
    observer.observe(el);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (viewport && rows.length > 0 && viewport.scrollTop !== position.scrollTop) {
      viewport.scrollTop = position.scrollTop;
    }
    renderRequest.current?.();
  }, [rows.length, rowHeight, bounds.revision, position.scrollTop]);

  const pan = useEvent((next: number) => {
    onPosition({ ...position, startSec: Math.max(0, Math.min(lastStart, next)) });
  });
  const zoom = useEvent((factor: number, anchor = 0.5) => {
    const nextZoom = Math.min(maxZoom, Math.max(1, timelineZoom * factor));
    const nextVisible = duration / nextZoom;
    const nextStart = startSec + anchor * (visibleSec - nextVisible);
    onPosition({
      ...position,
      zoom: nextZoom,
      startSec: Math.max(0, Math.min(duration - nextVisible, nextStart)),
    });
  });
  const resizeRows = useEvent((factor: number, y: number) => {
    const viewport = scroll.current;
    if (!viewport || !rows.length) return;
    const nextHeight = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(rowHeight * factor)));
    if (nextHeight === rowHeight) return;
    const offset = y - HEADER_HEIGHT;
    const rowOffset = Math.max(0, Math.min(rows.length, (viewport.scrollTop + offset) / rowHeight));
    const maxScroll = Math.max(0, HEADER_HEIGHT + rows.length * nextHeight - viewport.clientHeight);
    const scrollTop = Math.max(0, Math.min(maxScroll, rowOffset * nextHeight - offset));
    onPosition({ ...position, rowHeight: nextHeight, scrollTop });
  });
  const wheel = useEvent((event: WheelEvent) => {
    if (event.defaultPrevented || !rows.length) return;
    const rect = getViewportRect();
    const action = getViewerWheelAction(event, isMac);
    if (!action) return;
    event.preventDefault();
    if (
      !rect ||
      rect.width <= 0 ||
      event.clientX < rect.left ||
      event.clientX > rect.left + rect.width
    )
      return;

    switch (action.kind) {
      case "timeZoom":
        zoom(action.factor, (event.clientX - rect.left) / rect.width);
        break;
      case "heightZoom":
        resizeRows(action.factor, event.clientY - rect.top);
        break;
      case "timePan":
        pan(startSec + action.pixels / pxPerSec);
        break;
    }
  });
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    viewport.addEventListener("wheel", wheel, { passive: false });
    return () => viewport.removeEventListener("wheel", wheel);
  }, [wheel]);

  const viewerHotkeys = { enabled: rows.length > 0, preventDefault: true };
  useHotkeys(
    "right,left,shift+right,shift+left",
    (event) => {
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      pan(startSec + (direction * (event.shiftKey ? BIG_SHIFT_PX : SHIFT_PX)) / pxPerSec);
    },
    viewerHotkeys,
  );
  useHotkeys(
    "mod+left,mod+right",
    (event) => {
      const anchor =
        cursorSec !== undefined && cursorSec >= startSec && cursorSec <= startSec + visibleSec
          ? (cursorSec - startSec) / visibleSec
          : 0.5;
      zoom(event.key === "ArrowLeft" ? 0.8 : 1.25, anchor);
    },
    viewerHotkeys,
  );
  useHotkeys(
    "mod+up,mod+down",
    (event) => {
      const viewport = scroll.current;
      if (!viewport) return;
      const index = rows.findIndex(({ trackId }) => trackId === selected.at(-1));
      const selectedY = HEADER_HEIGHT + (index + 0.5) * rowHeight - viewport.scrollTop;
      const anchor =
        index >= 0 && selectedY >= 0 && selectedY <= viewport.clientHeight
          ? selectedY
          : viewport.clientHeight / 2;
      resizeRows(event.key === "ArrowUp" ? 0.8 : 1.25, anchor);
    },
    viewerHotkeys,
  );
  useHotkeys(
    "up,down,shift+up,shift+down",
    (event) => {
      const direction = event.key === "ArrowUp" ? -1 : 1;
      const endId = selectionEnd.current;
      const activeId = endId !== undefined && selectedIds.has(endId) ? endId : selected.at(-1);
      const index = activeId === undefined ? -1 : orderedIds.indexOf(activeId);
      const id = orderedIds[Math.max(0, Math.min(orderedIds.length - 1, index + direction))];
      select(id, event.shiftKey, false);
      scroll.current
        ?.querySelector(`[data-track-id="${id}"]`)
        ?.scrollIntoView({ block: "nearest" });
    },
    viewerHotkeys,
  );

  const placeCursor = (clientX: number) => {
    const rect = getViewportRect();
    if (!rect || !duration) return;
    setCursorSec(Math.max(0, Math.min(duration, startSec + (clientX - rect.left) / pxPerSec)));
  };
  const cursorDrag = useRef<number | null>(null);
  const overviewRow = rows.find((row) => row.trackId === overviewTrack?.id);

  return (
    <DevicePixelRatioContext.Provider value={dpr}>
      <div className={styles.timeline}>
        {overviewTrack && (
          <Overview
            key={revision}
            trackId={overviewTrack.id}
            idChArr={overviewChannels}
            maxTrackSec={duration}
            startSec={startSec}
            lensDurationSec={visibleSec}
            moveLens={(sec, anchor) => pan(sec - visibleSec * anchor)}
            resizeLensLeft={(sec) => {
              const end = startSec + visibleSec;
              const nextStart = Math.max(0, Math.min(end - minVisibleSec, sec));
              onPosition({ ...position, startSec: nextStart, zoom: duration / (end - nextStart) });
            }}
            resizeLensRight={(sec) => {
              const end = Math.min(duration, Math.max(startSec + minVisibleSec, sec));
              onPosition({ ...position, zoom: duration / (end - startSec) });
            }}
            resetLens={fitTimeline}
            needRefresh={false}
          />
        )}
        <div className={styles.controls}>
          <button
            disabled={!duration || timelineZoom <= 1}
            onClick={() => zoom(0.5)}
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            disabled={!duration || timelineZoom >= maxZoom}
            onClick={() => zoom(2)}
            aria-label="Zoom in"
          >
            +
          </button>
          <button disabled={!duration} onClick={fitTimeline}>
            Fit
          </button>
          <button disabled={!tracks.length} onClick={selectAll}>
            Select all
          </button>
          <button disabled={!canModifySelected} onClick={() => runAction("reloadSelected")}>
            Reload
          </button>
          <button disabled={!canModifySelected} onClick={() => runAction("removeSelected")}>
            Remove selected
          </button>
          <button
            disabled={!selected.length}
            onClick={() => moveSelection(-1)}
            aria-label="Move selected tracks up"
          >
            ↑
          </button>
          <button
            disabled={!selected.length}
            onClick={() => moveSelection(1)}
            aria-label="Move selected tracks down"
          >
            ↓
          </button>
        </div>
        {tracks
          .filter((track) => reloadErrors[track.id])
          .map((track) => (
            <div key={track.id} className={styles.details} role="alert">
              <span>
                {track.name} · {reloadErrors[track.id]}
              </span>
              <button disabled={busy} onClick={() => onReload([track.id])}>
                Retry
              </button>
              <button onClick={() => onIgnoreReloadError(track.id)}>Ignore</button>
              <button disabled={busy} onClick={() => onRemove([track.id])}>
                Remove
              </button>
            </div>
          ))}
        <div className={styles.viewerBody}>
          <div className={styles.axis}>
            <span className={styles.timeUnit}>{tracks.length > 0 && markers[0].at(-1)?.[1]}</span>
            <TimeAxis
              width={width}
              markersAndLength={markers}
              shiftWhenResize={false}
              startSec={startSec}
              pxPerSec={pxPerSec}
              moveLens={(sec, anchor) => pan(sec - anchor * visibleSec)}
              resetTimeAxis={fitTimeline}
              enableInteraction={Boolean(duration)}
              onClickWithoutMods={(event) => placeCursor(event.clientX)}
            />
          </div>
          <div
            className={styles.scroll}
            ref={scroll}
            onScroll={(event) => {
              const scrollTop = event.currentTarget.scrollTop;
              if (scrollTop !== position.scrollTop) onPosition({ ...position, scrollTop });
              renderRequest.current?.();
            }}
          >
            <div style={{ paddingTop: HEADER_HEIGHT }}>
              {orderedTracks.map((track) => {
                const displayName = track.displayName ?? track.name;
                const summary =
                  summaries?.revision === revision ? summaries.values.get(track.id) : undefined;
                const clipping = summary?.clipping.map(([channel, value]) =>
                  channel < 0 ? value : `Channel ${channel + 1} · ${value}`,
                );
                return (
                  <div
                    key={track.id}
                    className={styles.track}
                    style={{ height: rowHeight * track.channels }}
                    title={track.source}
                    data-track-id={track.id}
                    role="presentation"
                    onDragOver={(event) => {
                      if (draggedTrack.current !== null) event.preventDefault();
                    }}
                    onDrop={(event) => {
                      if (draggedTrack.current === null) return;
                      event.preventDefault();
                      event.stopPropagation();
                      moveTrack(track.id);
                      draggedTrack.current = null;
                    }}
                  >
                    <div className={styles.trackInfo}>
                      <div className={styles.name}>
                        <button
                          className={styles.trackName}
                          type="button"
                          aria-pressed={selectedIds.has(track.id)}
                          draggable
                          onDragStart={(event) => {
                            draggedTrack.current = track.id;
                            event.dataTransfer.setData(
                              "application/x-thesia-track",
                              String(track.id),
                            );
                          }}
                          onDragEnd={() => {
                            draggedTrack.current = null;
                          }}
                          onClick={(event) =>
                            select(track.id, event.shiftKey, event.ctrlKey || event.metaKey)
                          }
                        >
                          {displayName}
                        </button>
                        <button
                          onClick={() => onRemove([track.id])}
                          aria-label={`Remove ${displayName}`}
                        >
                          ×
                        </button>
                      </div>
                      <small>
                        {formatDuration(track.duration)} ·{" "}
                        {(track.sampleRate / 1000).toLocaleString(undefined, {
                          maximumFractionDigits: 3,
                        })}{" "}
                        kHz
                      </small>
                      {summary && (
                        <>
                          <small>
                            {[summary.format, summary.bitDepth, summary.bitrate]
                              .filter(Boolean)
                              .join(" · ")}
                          </small>
                          <small>{summary.loudness?.toFixed(2) ?? "−∞"} LUFS</small>
                        </>
                      )}
                      {!!clipping?.length && (
                        <small className={styles.clipping} title={clipping.join("\n")}>
                          {clipping.join(" · ")}
                        </small>
                      )}
                    </div>
                    <div className={styles.channels}>
                      {Array.from({ length: track.channels }, (_, channel) => (
                        <small
                          key={channel}
                          style={{ height: rowHeight }}
                          aria-label={`Channel ${channel + 1}`}
                        >
                          {CHANNEL[track.channels]?.[channel] ?? channel + 1}
                        </small>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
            <div
              ref={canvasArea}
              className={styles.canvasArea}
              role="presentation"
              onPointerDown={(event) => {
                if (event.button !== 0 || !event.isPrimary) return;
                const viewport = getViewportRect();
                if (!viewport) return;
                const contentY = event.clientY - viewport.top + getScrollTop() - HEADER_HEIGHT;
                const row = rows[Math.floor(contentY / rowHeight)];
                if (!row) return;
                const cursorX =
                  cursorSec === undefined ? -Infinity : (cursorSec - startSec) * pxPerSec;
                if (Math.abs(event.clientX - viewport.left - cursorX) > 4) {
                  select(row.trackId, event.shiftKey, event.ctrlKey || event.metaKey);
                }
                placeCursor(event.clientX);
                cursorDrag.current = event.pointerId;
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (cursorDrag.current === event.pointerId) placeCursor(event.clientX);
              }}
              onLostPointerCapture={() => {
                cursorDrag.current = null;
              }}
            >
              {overviewRow && (
                <span
                  className={styles.overviewOutline}
                  style={{
                    top: HEADER_HEIGHT + overviewRow.top,
                    height: overviewRow.track.channels * rowHeight,
                  }}
                />
              )}
              {cursorSec !== undefined &&
                cursorSec >= startSec &&
                cursorSec <= startSec + visibleSec && (
                  <span
                    className={styles.cursor}
                    style={{ left: (cursorSec - startSec) * pxPerSec }}
                  />
                )}
            </div>
            <div style={{ paddingTop: HEADER_HEIGHT }}>
              {rows.map(({ idChStr, trackId }) => (
                <div key={idChStr} className={styles.channelAxes}>
                  <AmpAxis
                    id={trackId}
                    height={rowHeight}
                    markersAndLength={ampMarkers}
                    ampRange={ampRange}
                    setAmpRange={setAmpRange}
                    resetAmpRange={resetAmpRange}
                    enableInteraction={userSettings.blend < 1}
                    keyboardActions
                  />
                  <FreqAxis
                    id={trackId}
                    height={rowHeight}
                    markersAndLength={freqMarkers}
                    maxTrackHz={maxTrackHz}
                    freqScale={freqScale}
                    hzRange={hzRange}
                    setHzRange={setHzRange}
                    resetHzRange={resetHzRange}
                    enableInteraction={userSettings.blend > 0}
                    keyboardActions
                  />
                </div>
              ))}
            </div>
          </div>
          {showColorScale && (
            <aside className={styles.colorLegend} aria-label="Spectrogram color scale">
              <span>dB</span>
              <div className={styles.colorScale} ref={legend}>
                <span
                  className={styles.colorBar}
                  style={{
                    background: paletteGradient,
                    width: COLORBAR_CANVAS_WIDTH,
                    height: legendBarHeight,
                  }}
                />
                <AxisCanvas
                  id={0}
                  width={DB_CANVAS_WIDTH}
                  height={legendHeight}
                  axisPadding={VERTICAL_AXIS_PADDING}
                  markerPos={DB_MARKER_POS}
                  markersAndLength={dBMarkers}
                  direction="V"
                  className="dBAxis"
                  endInclusive
                  formatTooltip={formatdBTooltip}
                />
              </div>
            </aside>
          )}
        </div>
        <AudioTrackViewport
          rows={rows}
          getViewportRect={getViewportRect}
          width={width}
          rowHeight={rowHeight}
          imageHeight={imageHeight}
          getScrollTop={getScrollTop}
          startSec={startSec}
          pxPerSec={pxPerSec}
          maxTrackHz={maxTrackHz}
          freqScale={freqScale}
          hzRange={hzRange}
          ampRange={ampRange}
          blend={userSettings.blend}
          selectedTrackIds={selected}
          isLoading={busy}
          isPlaying={false}
          getPlayheadSec={() => null}
          registerRenderRequest={registerRenderRequest}
          refreshToken={String(revision)}
          layoutRevision={bounds.revision}
          onFirstRender={onFirstRender}
        />
      </div>
    </DevicePixelRatioContext.Provider>
  );
}
