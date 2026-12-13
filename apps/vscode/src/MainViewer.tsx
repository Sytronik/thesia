import { useLayoutEffect, useMemo, useRef, useState } from "react";
import useEvent from "react-use-event-hook";
import { useDevicePixelRatio } from "use-device-pixel-ratio";
import type { UserSettings, AudioTrack, TimelinePosition } from "@thesia/viewer/api/host";
import WasmAPI from "@thesia/viewer/api/wasm-wrapper";
import { DevicePixelRatioContext } from "@thesia/viewer/contexts";
import useAxisMarkers from "@thesia/viewer/hooks/useAxisMarkers";
import AudioTrackViewport from "@thesia/viewer/modules/AudioTrackViewport";
import TimeAxis from "@thesia/viewer/prototypes/MainViewer/TimeAxis";
import {
  TIME_BOUNDARIES,
  TIME_CANVAS_HEIGHT,
  TIME_TICK_SIZE,
  TINY_MARGIN,
  VERTICAL_AXIS_PADDING,
} from "@thesia/viewer/prototypes/constants/tracks";
import styles from "./MainViewer.module.scss";

type Props = {
  tracks: AudioTrack[];
  userSettings: UserSettings;
  revision: number;
  busy: boolean;
  position: TimelinePosition;
  onPosition: (position: TimelinePosition) => void;
  onRemove: (id: number) => void;
  onFirstRender: () => void;
};

const ROW_HEIGHT = 120;
const IMAGE_HEIGHT = ROW_HEIGHT - 2 * VERTICAL_AXIS_PADDING;
const HEADER_HEIGHT = TIME_CANVAS_HEIGHT + TINY_MARGIN;
const AMPLITUDE: [number, number] = [-1, 1];
const noop = () => {};

export default function MainViewer({
  tracks,
  userSettings,
  revision,
  busy,
  position,
  onPosition,
  onRemove,
  onFirstRender,
}: Props) {
  const dpr = useDevicePixelRatio({ round: false });
  const scroll = useRef<HTMLDivElement>(null);
  const canvasArea = useRef<HTMLDivElement>(null);
  const renderRequest = useRef<(() => void) | null>(null);
  const [bounds, setBounds] = useState({ width: 1, revision: 0 });
  const duration = Math.max(0, ...tracks.map((track) => track.duration));
  const maxTrackHz = Math.max(1, ...tracks.map((track) => track.sampleRate / 2));
  const hzRange = useMemo<[number, number]>(() => [0, maxTrackHz], [maxTrackHz]);
  const rows = useMemo(
    () =>
      tracks
        .flatMap((track) =>
          Array.from({ length: track.channels }, (_, channel) => ({
            channel,
            track,
          })),
        )
        .map(({ track, channel }, index) => ({
          idChStr: `${track.id}_${channel}`,
          trackId: track.id,
          top: index * ROW_HEIGHT,
          hidden: false,
          track,
          channel,
        })),
    [tracks],
  );

  const width = bounds.width;
  const visibleSec = (duration || 1) / position.zoom;
  const lastStart = Math.max(0, duration - visibleSec);
  const startSec = Math.min(position.startSec, lastStart);
  const pxPerSec = width / visibleSec;
  const markers = useAxisMarkers({
    scaleTable: TIME_TICK_SIZE,
    boundaries: TIME_BOUNDARIES,
    getMarkers: WasmAPI.calcTimeAxisMarkers,
    canvasLength: width,
    scaleDeterminant: pxPerSec,
    drawOptions: { startSec, endSec: startSec + visibleSec, maxSec: duration || 1 },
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
  }, [rows.length, bounds.revision, position.scrollTop]);

  const pan = useEvent((next: number) => {
    onPosition({ ...position, startSec: Math.max(0, Math.min(lastStart, next)) });
  });
  const zoom = useEvent((factor: number, anchor = 0.5) => {
    const nextZoom = Math.min(1024, Math.max(1, position.zoom * factor));
    const nextVisible = duration / nextZoom;
    const nextStart = startSec + anchor * (visibleSec - nextVisible);
    onPosition({
      ...position,
      zoom: nextZoom,
      startSec: Math.max(0, Math.min(duration - nextVisible, nextStart)),
    });
  });
  useLayoutEffect(() => {
    const viewport = scroll.current;
    if (!viewport) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = getViewportRect();
        const anchor = rect
          ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
          : 0.5;
        zoom(Math.exp(-event.deltaY * 0.01), anchor);
      } else if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault();
        pan(startSec + (event.deltaX || event.deltaY) / pxPerSec);
      }
    };
    viewport.addEventListener("wheel", wheel, { passive: false });
    return () => viewport.removeEventListener("wheel", wheel);
  }, [getViewportRect, pan, pxPerSec, startSec, zoom]);

  return (
    <DevicePixelRatioContext.Provider value={dpr}>
      <div className={styles.timeline}>
        <div className={styles.controls}>
          <button
            disabled={!duration || position.zoom <= 1}
            onClick={() => zoom(0.5)}
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            disabled={!duration || position.zoom >= 1024}
            onClick={() => zoom(2)}
            aria-label="Zoom in"
          >
            +
          </button>
          <button
            disabled={!duration}
            onClick={() => onPosition({ ...position, startSec: 0, zoom: 1 })}
          >
            Fit
          </button>
          <input
            type="range"
            aria-label="Timeline position"
            min={0}
            max={lastStart || 1}
            step="any"
            disabled={!lastStart}
            value={startSec}
            onChange={(event) => pan(event.currentTarget.valueAsNumber)}
          />
        </div>
        <div className={styles.axis}>
          <TimeAxis
            width={width}
            markersAndLength={markers}
            shiftWhenResize={false}
            startSec={startSec}
            pxPerSec={pxPerSec}
            moveLens={(sec, anchor) => pan(sec - anchor * visibleSec)}
            resetTimeAxis={() => onPosition({ ...position, startSec: 0, zoom: 1 })}
            enableInteraction={Boolean(duration)}
            onClickWithoutMods={noop}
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
          <div className={styles.labels} style={{ paddingTop: HEADER_HEIGHT }}>
            {rows.map(({ idChStr, track, channel }) => (
              <div
                key={idChStr}
                className={styles.track}
                style={{ height: ROW_HEIGHT }}
                title={track.source}
              >
                <div className={styles.name}>
                  <strong>{track.name}</strong>
                  {channel === 0 && (
                    <button onClick={() => onRemove(track.id)} aria-label={`Remove ${track.name}`}>
                      ×
                    </button>
                  )}
                </div>
                <small className={styles.source}>{track.source}</small>
                <small>
                  {track.channels > 1 ? `Channel ${channel + 1} · ` : ""}
                  {(track.sampleRate / 1000).toFixed(1)} kHz
                </small>
              </div>
            ))}
          </div>
          <div ref={canvasArea} className={styles.canvasArea} />
        </div>
        <AudioTrackViewport
          rows={rows}
          getViewportRect={getViewportRect}
          width={width}
          rowHeight={ROW_HEIGHT}
          imageHeight={IMAGE_HEIGHT}
          getScrollTop={getScrollTop}
          startSec={startSec}
          pxPerSec={pxPerSec}
          maxTrackHz={maxTrackHz}
          freqScale={userSettings.specSetting.freqScale}
          hzRange={hzRange}
          ampRange={AMPLITUDE}
          blend={userSettings.blend}
          selectedTrackIds={[]}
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
