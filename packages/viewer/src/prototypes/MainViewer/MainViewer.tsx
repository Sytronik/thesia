import { channelKey } from "../../modules/renderMetadata";
import { useRenderMetadata } from "../../hooks/useRenderMetadata";
import { useViewerSubscription } from "./useViewerSubscription";
import { useTimelinePosition } from "./useTimelinePosition";
import { usePlaybackFollow } from "./usePlaybackFollow";
import { useViewerAxes } from "./useViewerAxes";
import { useTrackDrag } from "./useTrackDrag";
import { useVerticalScroll, useScrollCorrection } from "./useVerticalScroll";
import {
  buildRows,
  displayRows,
  isAudioRow,
  scrollAtCursor,
  scrollAtCenter,
  FILE_DROP_INDICATOR_HEIGHT,
  TRACK_HEADER_HEIGHT,
} from "./rowGeometry";
import { timelineGeometry } from "./timelineGeometry";
import React, { useRef, useCallback, useEffect, useMemo, useState } from "react";
import { throttle } from "throttle-debounce";
import useRefs from "@thesia/viewer/hooks/useRefs";
import AudioTrackViewport, {
  AudioTrackViewportRect,
} from "@thesia/viewer/modules/AudioTrackViewport";
import SplitView from "../../modules/SplitView";
import useEvent from "react-use-event-hook";
import { useHotkeys } from "react-hotkeys-hook";
import type { AnalysisBounds, TrackInfo, FreqScale, TimelinePosition } from "../../api/host";
import Locator from "../../modules/Locator";
import styles from "./MainViewer.module.scss";
import AmpAxis from "./AmpAxis";
import ColorMap from "./ColorMap";
import ErrorBox from "./ErrorBox";
import FreqAxis from "./FreqAxis";
import Overview from "@thesia/viewer/prototypes/Overview/Overview";
import TrackLabel from "./TrackInfo";
import TimeUnitSection from "./TimeUnitSection";
import TimeAxis from "@thesia/viewer/prototypes/MainViewer/TimeAxis";
import TrackAddButtonSection from "./TrackAddButtonSection";
import {
  MIN_HZ_RANGE,
  MIN_HEIGHT,
  MAX_HEIGHT,
  VERTICAL_AXIS_PADDING,
  DEFAULT_AMP_RANGE,
  BIG_SHIFT_PX,
  SHIFT_PX,
  TINY_MARGIN,
  TIME_CANVAS_HEIGHT,
  AXIS_SPACE,
} from "@thesia/viewer/prototypes/constants/tracks";
import { getViewerWheelAction } from "@thesia/viewer/utils/viewerWheel";
import TrackInfoDragLayer from "./TrackInfoDragLayer";

export type ViewerActions = {
  freqZoomIn: () => void;
  freqZoomOut: () => void;
  timeZoomIn: () => void;
  timeZoomOut: () => void;
  resetAmpRange: () => void;
  resetHzRange: () => void;
  fitTimeline: () => void;
  selectAll: () => void;
  dragOver: (y: number) => number;
  dragLeave: () => void;
  drop: (paths: string[], y: number) => void;
};

type ListenEdit = (id: number, edit: () => void) => Promise<() => void>;

export type ViewerBindings = {
  isApple: boolean;
  fetchData: (id: number) => Promise<TrackSummaryData>;

  subscribe: (actions: ViewerActions) => () => void;
  showTrackContextMenu?: () => void;
  listenEdit?: ListenEdit;
  listenEditUpper?: ListenEdit;
  listenEditLower?: ListenEdit;
};

type MainViewerProps = ViewerBindings & {
  tracks: ReadonlyMap<number, TrackInfo>;
  analysisRevision: number;
  cursorSec?: number;
  initialPosition?: TimelinePosition;
  onPosition?: (position: Partial<TimelinePosition>) => void;
  onFirstRender?: () => void;
  analysisBounds?: AnalysisBounds;
  freqScale: FreqScale;
  reloadErrors?: Record<number, string>;
  trackIds: number[];
  erroredTrackIds: number[];
  selectedTrackIds: number[];
  selectionIsAdded: boolean;
  channelsByTrack: ChannelsByTrack;
  isLoading: boolean;

  maxTrackSec: number;
  maxTrackHz: number;
  blend: number;
  commonNormalize: NormalizeTarget;
  commonGuardClipping: GuardClippingMode;
  player: {
    selectSecRef: React.RefObject<number>;
    setSelectSec: (sec: number) => void;
    isPlaying?: boolean;
    positionSecRef?: React.RefObject<number>;
    seek?: (sec: number) => void;
  };
  openAudioTracksHandler: () => void | Promise<void>;
  addDroppedFile?: (paths: string[], trackIdx: number) => void | Promise<void>;
  reloadTracks: (ids: number[]) => void | Promise<void>;
  ignoreError: (id: number) => void;
  removeTracks: (ids: number[]) => void;
  hideTracks: (dragId: number, ids: number[]) => number;
  changeTrackOrder: (dragIdx: number, hoverIdx: number) => void;
  showHiddenTracks: (hoverIdx: number) => void;
  selectTrack: (e: MouseOrKeyboardEvent | null, id: number, trackIds: number[]) => number[];
  selectAllTracks: (trackIds: number[]) => void;
};

const OVERVIEW_TRACK_BORDER_WIDTH = 2;

function MainViewer(props: MainViewerProps) {
  const {
    subscribe,
    analysisBounds,
    freqScale,
    initialPosition,
    onPosition,
    trackIds,
    erroredTrackIds,
    selectedTrackIds,
    selectionIsAdded,
    channelsByTrack,
    isLoading,

    maxTrackSec,
    maxTrackHz,
    blend,
    commonNormalize,
    commonGuardClipping,
    player,
    openAudioTracksHandler,
    addDroppedFile,
    ignoreError,
    reloadTracks,
    removeTracks,
    hideTracks,
    changeTrackOrder,
    showHiddenTracks,
    selectTrack,
    selectAllTracks,
  } = props;

  const mainViewerElem = useRef<HTMLDivElement | null>(null);

  const [startSec, setStartSec] = useState<number>(0);
  const [pxPerSec, setPxPerSec] = useState<number>(100);
  const [canvasIsFit, setCanvasIsFit] = useState<boolean>(true);
  const [requestedHzRange, setHzRange] = useState<[number, number]>([
    initialPosition?.hzRange?.[0] ?? 0,
    initialPosition?.hzRange?.[1] ?? Infinity,
  ]);
  const hzRange = useMemo<[number, number]>(() => {
    const minSpan = Math.min(MIN_HZ_RANGE, maxTrackHz);
    const upper = Math.max(minSpan, Math.min(requestedHzRange[1], maxTrackHz));
    return [
      Math.min(requestedHzRange[0], upper - minSpan),
      requestedHzRange[1] === Infinity ? Infinity : upper,
    ];
  }, [maxTrackHz, requestedHzRange]);
  const setHzRangeIfNotSame = useEvent((newHzRange: [number, number]) => {
    if (hzRange[0] !== newHzRange[0] || hzRange[1] !== newHzRange[1]) setHzRange(newHzRange);
  });
  const [ampRange, setAmpRange] = useState<[number, number]>(
    initialPosition?.ampRange ?? [...DEFAULT_AMP_RANGE],
  );
  const setAmpRangeIfNotSame = useEvent((newAmpRange: [number, number]) => {
    if (ampRange[0] !== newAmpRange[0] || ampRange[1] !== newAmpRange[1]) setAmpRange(newAmpRange);
  });

  const [width, setWidth] = useState(0);
  const timeline = timelineGeometry(width, maxTrackSec, startSec, pxPerSec);
  const { endSec } = timeline;

  const [height, setHeight] = useState(initialPosition?.rowHeight ?? 250);
  const [viewportLayoutRevision, setViewportLayoutRevision] = useState(0);
  const imgHeight = height - 2 * VERTICAL_AXIS_PADDING;
  const [colorMapHeight, setColorMapHeight] = useState(250);
  const colorBarHeight = colorMapHeight - 2 * VERTICAL_AXIS_PADDING;

  const splitViewElem = useRef<SplitViewHandleElement>(null);
  const requestAudioViewportRenderRef = useRef<(() => void) | null>(null);
  const timeAxisCanvasElem = useRef<AxisCanvasHandleElement>(null);
  const selectLocatorElem = useRef<LocatorHandleElement>(null);

  const [trackInfosRef, registerTrackInfos] = useRefs<TrackInfoElement>();

  const needFollowCursor = useRef<boolean>(true);
  const {
    fileDropIdx,
    draggingTrackId,
    trackIdsWithFileDropIndicator,
    dragOver,
    dragLeave,
    drop,
    hideDraggingImage,
    clearDraggingImage,
  } = useTrackDrag(trackIds, trackInfosRef, addDroppedFile);

  const overviewTrackId =
    trackIds.length > 0 && selectedTrackIds.length > 0
      ? selectedTrackIds[selectedTrackIds.length - 1]
      : null;

  const getChannels = useEvent(() => Array.from(channelsByTrack.values()).flat());
  const layoutRows = useMemo(
    () => buildRows(trackIdsWithFileDropIndicator, channelsByTrack, height, draggingTrackId),
    [draggingTrackId, height, channelsByTrack, trackIdsWithFileDropIndicator],
  );
  const audioViewportRows = useMemo(() => layoutRows.filter(isAudioRow), [layoutRows]);
  const overviewTrackOutline = useMemo(() => {
    if (overviewTrackId === null) return null;
    const rows = audioViewportRows.filter(({ trackId }) => trackId === overviewTrackId);
    if (rows.length === 0) return null;
    const firstRow = rows[0];
    const lastRow = rows[rows.length - 1];
    const outlineTop =
      TRACK_HEADER_HEIGHT + firstRow.top + VERTICAL_AXIS_PADDING - OVERVIEW_TRACK_BORDER_WIDTH;
    const outlineHeight =
      lastRow.top -
      firstRow.top +
      height -
      2 * VERTICAL_AXIS_PADDING +
      2 * OVERVIEW_TRACK_BORDER_WIDTH;
    return (
      <div
        className={styles.overviewTrackOutline}
        style={{ top: outlineTop, right: AXIS_SPACE, left: 0, height: outlineHeight }}
      />
    );
  }, [audioViewportRows, height, overviewTrackId]);
  const getAudioViewportRect = useEvent((): AudioTrackViewportRect | null => {
    const timeAxisRect = timeAxisCanvasElem.current?.getBoundingClientRect() ?? null;
    const splitViewRect = splitViewElem.current?.getBoundingClientRect() ?? null;
    if (!timeAxisRect || !splitViewRect) return null;
    return {
      left: timeAxisRect.left,
      top: splitViewRect.top,
      width,
      height: splitViewRect.height,
    };
  });
  const getViewportScrollTop = useEvent(() => splitViewElem.current?.scrollTop() ?? 0);
  const getChannelRect = useEvent((source: TrackChannels[number]) => {
    const viewportRect = getAudioViewportRect();
    const row = audioViewportRows.find((value) => value.rowKey === channelKey(source));
    if (!viewportRect || !row) return new DOMRect();
    return new DOMRect(
      viewportRect.left,
      viewportRect.top +
        TIME_CANVAS_HEIGHT +
        TINY_MARGIN +
        row.top -
        getViewportScrollTop() +
        VERTICAL_AXIS_PADDING,
      width,
      imgHeight,
    );
  });

  const metadata = useRenderMetadata(props.tracks, props.analysisRevision);
  const {
    timeMarkersAndLength,
    timeUnitLabel,
    ampMarkersAndLength,
    freqMarkersAndLength,
    minMaxdB,
    dBMarkersAndLength,
  } = useViewerAxes({
    startSec,
    endSec,
    maxTrackSec,
    trackIds,
    width,
    pxPerSec,
    ampRange,
    imgHeight,
    maxTrackHz,
    hzRange,
    freqScale,
    colorBarHeight,

    analysisBounds,
  });

  const setSelectSec = useEvent(player.setSelectSec);
  const throttledSetSelectSec = useMemo(() => throttle(1000 / 70, setSelectSec), [setSelectSec]);

  useEffect(() => () => throttledSetSelectSec.cancel(), [throttledSetSelectSec]);

  const normalizeStartSec = useEvent(timeline.normalizeStartSec);
  const normalizePxPerSec = useEvent(timeline.normalizePxPerSec);
  const applyLens = useEvent((next: ReturnType<typeof timeline.update>) => {
    setStartSec(next.startSec);
    setPxPerSec(next.pxPerSec);
    setCanvasIsFit(next.isFit);
  });
  const updateLensParams = useEvent((params: OptionalLensParams, turnOffFollowCursor = true) => {
    if (player.isPlaying && turnOffFollowCursor) needFollowCursor.current = false;
    applyLens(timeline.update(params));
  });
  const moveLens = useEvent((sec: number, anchorRatio: number) =>
    updateLensParams(timeline.move(sec, anchorRatio)),
  );
  const resizeLensLeft = useEvent((sec: number) => updateLensParams(timeline.resizeLeft(sec)));
  const resizeLensRight = useEvent((sec: number) => updateLensParams(timeline.resizeRight(sec)));

  const calcZoomedHeight = useEvent((baseHeight: number, delta: number) => {
    return Math.round(Math.min(Math.max(baseHeight + delta, MIN_HEIGHT), MAX_HEIGHT));
  });
  const scroll = useVerticalScroll(splitViewElem, setHeight);
  const {
    getPendingNativeScrollTop,
    updateHeightAndScrollTop,
    pendingHeightRef,
    applyVerticalZoomScrollTop,
  } = scroll;
  const zoomHeightAtCursor = useEvent((factor: number, cursorClientY: number) => {
    const baseHeight = pendingHeightRef.current ?? height;
    const newHeight = calcZoomedHeight(baseHeight, (factor - 1) * baseHeight);
    const rect = splitViewElem.current?.getBoundingClientRect();
    if (!rect || !layoutRows.length) return;
    const newScrollTop = scrollAtCursor(
      layoutRows,
      height,
      baseHeight,
      newHeight,
      cursorClientY - rect.y,
      getPendingNativeScrollTop(),
    );
    if (newScrollTop === null) return;
    updateHeightAndScrollTop(baseHeight, newHeight, newScrollTop);
  });

  const onMouseDown = (e: React.MouseEvent) => {
    const rect = timeAxisCanvasElem.current?.getBoundingClientRect() ?? null;
    if (rect === null) return;
    if (e.button !== 0 || e.clientX < rect.left || e.clientX >= rect.right) return; // TrackInfo handles selection on mouseup
    if (e.clientY < rect.bottom) return; // click on TimeAxis fires the other event

    if (selectLocatorElem.current?.isOnLocator(e.clientX) ?? false) {
      changeLocatorByMouse(e, false, false, false);
      onSelectLocatorMouseDown();
    } else {
      for (const id of trackIds) {
        const trackInfoElem = trackInfosRef.current[`${id}`];
        if (!trackInfoElem) continue;
        const trackInfoRect = trackInfoElem.getBoundingClientRect();
        if (!trackInfoRect) continue;
        if (trackInfoRect.y <= e.clientY && e.clientY <= trackInfoRect.y + trackInfoRect.height) {
          selectTrack(e, id, trackIds);
          break;
        }
      }
      changeLocatorByMouse(e, player.isPlaying, false, false);
      if (!player.isPlaying && props.cursorSec !== undefined) onSelectLocatorMouseDown();
    }
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (mainViewerElem.current === null) return;
    if (selectLocatorElem.current?.isOnLocator(e.clientX) ?? false) {
      mainViewerElem.current.style.cursor = "col-resize";
    } else {
      mainViewerElem.current.style.cursor = "default";

      // if on one of audio rows, cursor should be crosshair
      for (const source of getChannels()) {
        const rect = getChannelRect(source);
        if (
          rect.left <= e.clientX &&
          e.clientX <= rect.right &&
          rect.top <= e.clientY &&
          e.clientY <= rect.bottom
        ) {
          mainViewerElem.current.style.cursor = "crosshair";
          break;
        }
      }
    }
  };

  const handleWheel = useEvent((e: WheelEvent) => {
    if (!trackIds.length) return;

    const action = getViewerWheelAction(e, props.isApple);
    if (!action) return;

    e.preventDefault();
    const anImgBoundngRect = getAudioViewportRect();
    if (!anImgBoundngRect) return;
    if (
      e.clientX > anImgBoundngRect.left + anImgBoundngRect.width ||
      e.clientX < anImgBoundngRect.left
    )
      return;

    switch (action.kind) {
      case "timeZoom": {
        updateLensParams(timeline.zoomAt(action.factor, e.clientX - anImgBoundngRect.left));
        break;
      }
      case "heightZoom":
        zoomHeightAtCursor(action.factor, e.clientY);
        break;
      case "timePan":
        updateLensParams({ startSec: startSec + action.pixels / pxPerSec });
        break;
    }
  });

  const viewportResizeRequestRef = useRef<number | null>(null);
  const onVerticalViewportChange = useEvent(() => {
    const actualScrollTop = splitViewElem.current?.scrollTop() ?? 0;
    onPosition?.({ scrollTop: actualScrollTop });
    scroll.recordScroll(actualScrollTop);
    requestAudioViewportRenderRef.current?.();
  });
  const onVerticalViewportResize = useEvent(() => {
    if (viewportResizeRequestRef.current !== null) return;
    viewportResizeRequestRef.current = requestAnimationFrame(() => {
      viewportResizeRequestRef.current = null;
      setViewportLayoutRevision((value) => value + 1);
    });
  });
  useEffect(
    () => () => {
      if (viewportResizeRequestRef.current !== null) {
        cancelAnimationFrame(viewportResizeRequestRef.current);
      }
    },
    [],
  );

  const unHideDraggingImage = useEvent(() => {
    clearDraggingImage();
    onVerticalViewportResize();
  });

  // without useEvent, sometimes (when busy?) onClick event is not handled by this function.
  const changeLocatorByMouse = useEvent(
    (
      e: React.MouseEvent | MouseEvent,
      isPlayhead: boolean = false,
      allowOutside: boolean = true,
      preventDefault: boolean = true,
    ) => {
      const rect = timeAxisCanvasElem.current?.getBoundingClientRect() ?? null;
      if (rect === null) return;
      if (e.clientY < rect.bottom && e.altKey) return; // alt+click on TimeAxis fires the other event
      if (preventDefault) e.preventDefault();
      if (trackIds.length === 0) return;
      if (e.clientY < rect.top) return; // when cursor is between Overview and TimeAxis
      const cursorX = e.clientX - rect.left;
      if (!allowOutside) {
        if (cursorX < 0 || cursorX >= width) return;
        if (isPlayhead) {
          const lastChannels = channelsByTrack.get(trackIds[trackIds.length - 1]);
          if (lastChannels?.length) {
            const lastChannel = lastChannels[lastChannels.length - 1];
            const lastChImgRect = getChannelRect(lastChannel);
            if (e.clientY > lastChImgRect.bottom) return;
          }
        }
      }

      if (mainViewerElem.current === null) return;
      mainViewerElem.current.style.cursor = "col-resize";

      const sec = startSec + cursorX / pxPerSec;
      if (isPlayhead) player.seek?.(sec);
      else throttledSetSelectSec(sec);
    },
  );

  const changeLocatorByMouseNotAllowOutside = useEvent((e: React.MouseEvent) => {
    changeLocatorByMouse(e, player.isPlaying, false);
  });

  const endSelectLocatorDrag = useEvent(() => {
    document.removeEventListener("mousemove", changeLocatorByMouse);
  });

  useEffect(
    () => () => {
      document.removeEventListener("mousemove", changeLocatorByMouse);
      document.removeEventListener("mouseup", endSelectLocatorDrag);
    },
    [changeLocatorByMouse, endSelectLocatorDrag],
  );

  // Browsing Hotkeys
  useHotkeys(
    "right, left, shift+right, shift+left",
    (_, hotkey) => {
      if (hotkey.mod) return;
      if (trackIds.length === 0) return;
      const shiftPx = hotkey.shift ? BIG_SHIFT_PX : SHIFT_PX;
      let shiftSec = shiftPx / pxPerSec;
      if (hotkey.keys?.join("").endsWith("left")) shiftSec = -shiftSec;
      updateLensParams({ startSec: startSec + shiftSec });
    },
    [pxPerSec, startSec, trackIds, updateLensParams],
  );

  const zoomHeightAndScrollToSelectedTrack = (isZoomOut: boolean) => {
    if (trackIds.length === 0) return;

    const baseHeight = pendingHeightRef.current ?? height;
    let delta = 2 ** (Math.floor(Math.log2(baseHeight)) - 1.2);
    if (isZoomOut) delta = -delta;
    const newHeight = calcZoomedHeight(baseHeight, delta);
    if (splitViewElem.current === null) return;
    const splitViewHeight =
      (splitViewElem.current.getBoundingClientRect()?.height ?? 0) - TRACK_HEADER_HEIGHT;
    const newScrollTop = scrollAtCenter(
      layoutRows,
      height,
      baseHeight,
      newHeight,
      splitViewHeight,
      getPendingNativeScrollTop(),
    );
    if (newScrollTop === null) return;
    updateHeightAndScrollTop(baseHeight, newHeight, newScrollTop);
  };
  const freqZoomIn = useEvent(() => zoomHeightAndScrollToSelectedTrack(false));
  const freqZoomOut = useEvent(() => zoomHeightAndScrollToSelectedTrack(true));
  useHotkeys("mod+down", freqZoomIn, { preventDefault: true }, [freqZoomIn]);
  useHotkeys("mod+up", freqZoomOut, { preventDefault: true }, [freqZoomOut]);
  const zoomLens = useEvent((isZoomOut: boolean) => {
    let pxPerSecDelta = 2 ** (Math.floor(Math.log2(pxPerSec)) - 1.2);
    if (isZoomOut) pxPerSecDelta = -pxPerSecDelta;

    const newPxPerSec = normalizePxPerSec(pxPerSec + pxPerSecDelta, 0);
    const selectSec = player.selectSecRef.current ?? 0;
    const newStartSec = normalizeStartSec(
      selectSec - ((selectSec - startSec) * pxPerSec) / newPxPerSec,
      newPxPerSec,
      maxTrackSec,
    );
    updateLensParams({ startSec: newStartSec, pxPerSec: newPxPerSec });
  });
  const timeZoomIn = useEvent(() => {
    if (maxTrackSec > 0) zoomLens(false);
  });
  const timeZoomOut = useEvent(() => {
    if (maxTrackSec > 0) zoomLens(true);
  });
  useHotkeys(
    "mod+left, mod+right",
    (_, hotkey) => {
      if (hotkey.keys?.join("").endsWith("left")) timeZoomOut();
      else timeZoomIn();
    },
    { preventDefault: true },
    [timeZoomIn, timeZoomOut],
  );
  // Track Selection Hotkeys
  const selectAllTracksEvent = useEvent(() => selectAllTracks(trackIds));
  useHotkeys("mod+a", selectAllTracksEvent, { preventDefault: true }, [selectAllTracksEvent]);
  useHotkeys(
    "down, up, shift+down, shift+up",
    (e, hotkey) => {
      if (trackIds.length === 0) return;
      const recentSelectedIdx = trackIds.indexOf(selectedTrackIds[selectedTrackIds.length - 1]);
      const newSelectId = hotkey.keys?.join("").endsWith("down")
        ? trackIds[Math.min(recentSelectedIdx + 1, trackIds.length - 1)]
        : trackIds[Math.max(recentSelectedIdx - 1, 0)];
      selectTrack(e, newSelectId, trackIds);
    },
    { preventDefault: true },
    [trackIds, selectedTrackIds, selectTrack],
  );

  const resetHzRange = useEvent(() => setTimeout(() => setHzRange([0, Infinity])));
  const resetAmpRange = useEvent(() => setTimeout(() => setAmpRange([...DEFAULT_AMP_RANGE])));
  const resetTimeAxis = useEvent(() => setCanvasIsFit(true));
  useViewerSubscription(subscribe, {
    freqZoomIn,
    freqZoomOut,
    timeZoomIn,
    timeZoomOut,
    selectAll: selectAllTracksEvent,
    fitTimeline: resetTimeAxis,
    resetHzRange,
    resetAmpRange,
    dragOver,
    dragLeave,
    drop,
  });

  useScrollCorrection(height, scroll);

  const cursorSec = props.cursorSec;
  usePlaybackFollow(
    player,
    cursorSec,
    needFollowCursor,
    initialPosition?.cursorSec,
    { startSec, endSec, width, pxPerSec },
    updateLensParams,
  );

  // locator
  const getTimeAxisBoundingLeftWidthTop = useEvent(() => {
    const rect = timeAxisCanvasElem.current?.getBoundingClientRect() ?? null;
    if (rect === null) return null;
    return [rect.left, rect.width, rect.top] as [number, number, number];
  });

  // select locator
  const getSelectLocatorTopBottom: () => [number, number] = useEvent(() => [
    0,
    splitViewElem.current?.getBoundingClientRect()?.height ?? 500,
  ]);
  const calcSelectLocatorPos = useEvent(
    () => ((player.selectSecRef.current ?? 0) - startSec) * pxPerSec,
  );
  const onSelectLocatorMouseDown = useEvent(() => {
    document.addEventListener("mousemove", changeLocatorByMouse);
    document.addEventListener("mouseup", endSelectLocatorDrag, { once: true });
  });

  // playhead
  const getTimeAxisPlayheadTopBottom = useEvent(() => [0, TIME_CANVAS_HEIGHT] as [number, number]);
  const calcPlayheadPos = useEvent(() =>
    player.isPlaying ? ((player.positionSecRef?.current ?? 0) - startSec) * pxPerSec : -Infinity,
  );

  // auto-scroll to the recently selected track
  const reducerForTrackInfoElemRange = useEvent(
    (
      prev: {
        topPlusHalf: number;
        bottomMinusHalf: number;
        topElem: TrackInfoElement | null;
        bottomElem: TrackInfoElement | null;
        topId: number;
        bottomId: number;
      },
      id: number,
    ) => {
      const numChannels = displayRows(channelsByTrack.get(id))?.length ?? 0;
      if (numChannels <= 0) return prev;
      const trackInfoElem = trackInfosRef.current[`${id}`];
      if (!trackInfoElem) return prev;
      const infoRect = trackInfoElem.getBoundingClientRect();
      if (infoRect === null) return prev;
      let currTopPlusHalf = infoRect.top + infoRect.height / numChannels / 2;
      let currTopElem = prev.topElem;
      let currTopId = prev.topId;
      if (currTopPlusHalf < prev.topPlusHalf) {
        currTopElem = trackInfoElem;
        currTopId = id;
      } else {
        currTopPlusHalf = prev.topPlusHalf;
      }
      let currBottomMinusHalf = infoRect.bottom - infoRect.height / numChannels / 2;
      let currBottomElem = prev.bottomElem;
      let currBottomId = prev.bottomId;
      if (currBottomMinusHalf > prev.bottomMinusHalf) {
        currBottomElem = trackInfoElem;
        currBottomId = id;
      } else {
        currBottomMinusHalf = prev.bottomMinusHalf;
      }
      return {
        topPlusHalf: currTopPlusHalf,
        bottomMinusHalf: currBottomMinusHalf,
        topElem: currTopElem,
        bottomElem: currBottomElem,
        topId: currTopId,
        bottomId: currBottomId,
      };
    },
  );
  useEffect(() => {
    if (selectedTrackIds.length === 0 || !selectionIsAdded) return;
    const viewRect = splitViewElem.current?.getBoundingClientRect() ?? null;
    if (viewRect === null) return;
    const { topPlusHalf, bottomMinusHalf, topElem, bottomElem, topId, bottomId } =
      selectedTrackIds.reduce(reducerForTrackInfoElemRange, {
        topPlusHalf: Infinity,
        bottomMinusHalf: -Infinity,
        topElem: null,
        bottomElem: null,
        topId: -1,
        bottomId: -1,
      });
    if (
      topId === selectedTrackIds[selectedTrackIds.length - 1] &&
      topPlusHalf < viewRect.top + TIME_CANVAS_HEIGHT
    ) {
      topElem?.scrollIntoView(true);
    } else if (
      bottomId === selectedTrackIds[selectedTrackIds.length - 1] &&
      bottomMinusHalf > viewRect.bottom
    ) {
      bottomElem?.scrollIntoView(false);
    }
  }, [selectedTrackIds, selectionIsAdded, reducerForTrackInfoElemRange]);

  useTimelinePosition({
    timeline,
    trackIds,
    width,
    maxTrackSec,
    canvasIsFit,
    isLoading,
    initialPosition,
    updateLensParams,
    applyVerticalZoomScrollTop,
    ampRange,
    requestedHzRange,
    startSec,
    pxPerSec,
    height,
    onPosition,
  });

  const mainViewerElemCallback = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) {
        mainViewerElem.current?.removeEventListener("wheel", handleWheel);
        mainViewerElem.current = null;
        return;
      }
      node.addEventListener("wheel", handleWheel, { passive: false });
      mainViewerElem.current = node;
    },
    [handleWheel],
  );

  const selectTrackByTrackInfo = useEvent((e, id) => selectTrack(e, id, trackIds));
  const getPlayheadSec = useEvent(() => player.positionSecRef?.current ?? null);
  const registerAudioViewportRenderRequest = useEvent((requestRender: (() => void) | null) => {
    requestAudioViewportRenderRef.current = requestRender;
  });
  const setCanvasWidth = useEvent((newWidth: number) => {
    const nextWidth = Math.max(newWidth - OVERVIEW_TRACK_BORDER_WIDTH, 0);
    if (nextWidth === width) {
      // In narrow panes the divider can move while the plot stays at minimum width.
      setViewportLayoutRevision((value) => value + 1);
      return;
    }
    // Commit the scale with the width so the first resized frame uses the new lens.
    setWidth(nextWidth);
    if (nextWidth > 0 && maxTrackSec > 0 && trackIds.length) {
      const resized = timelineGeometry(nextWidth, maxTrackSec, startSec, pxPerSec);
      applyLens(resized.update(resized.fit(canvasIsFit)));
    }
  });

  const leftPane = (
    <>
      <div className={styles.stickyHeader}>
        <TimeUnitSection key="time_unit_label" timeUnitLabel={timeUnitLabel} />
      </div>
      <div className={styles.dummyBoxForStickyHeader} />
      <TrackInfoDragLayer />
      {trackIdsWithFileDropIndicator.map((trackId, trackWithIndicatorIdx) => {
        if (trackId === -1) {
          return (
            <div
              key="file_drop_indicator_left"
              className={styles.fileDropIndicator}
              style={{ height: FILE_DROP_INDICATOR_HEIGHT }}
            />
          );
        }
        const trackIdx =
          fileDropIdx > -1 && trackWithIndicatorIdx > fileDropIdx
            ? trackWithIndicatorIdx - 1
            : trackWithIndicatorIdx;
        const isSelected = selectedTrackIds.includes(trackId);
        return (
          <TrackLabel
            fetchData={props.fetchData}
            showTrackContextMenu={props.showTrackContextMenu}
            ref={registerTrackInfos(`${trackId}`)}
            key={trackId}
            id={trackId}
            trackIdx={trackIdx}
            trackChannels={channelsByTrack.get(trackId) || []}
            selectedTrackIds={selectedTrackIds}
            channelHeight={height}
            imgHeight={imgHeight}
            isSelected={isSelected}
            commonNormalize={commonNormalize}
            commonGuardClipping={commonGuardClipping}
            selectTrack={selectTrackByTrackInfo}
            hideTracks={hideTracks}
            hideImage={hideDraggingImage}
            onDnd={changeTrackOrder}
            showHiddenTracks={showHiddenTracks}
            showHiddenImage={unHideDraggingImage}
          />
        );
      })}
      <TrackAddButtonSection
        key="track_add_button"
        openAudioTracksHandler={openAudioTracksHandler}
      />
    </>
  );

  const rightPane = (
    <>
      <div className={`${styles.trackRightHeader}  ${styles.stickyHeader}`}>
        <TimeAxis
          key="time_axis"
          ref={timeAxisCanvasElem}
          width={width}
          markersAndLength={timeMarkersAndLength}
          shiftWhenResize={!canvasIsFit}
          startSec={startSec}
          pxPerSec={pxPerSec}
          moveLens={moveLens}
          resetTimeAxis={resetTimeAxis}
          enableInteraction={maxTrackSec > 0}
          onClickWithoutMods={changeLocatorByMouseNotAllowOutside}
        />
        <div className={styles.trackOutlineSpacer} style={{ width: OVERVIEW_TRACK_BORDER_WIDTH }} />
        <span className={styles.axisLabelSection}>Amp</span>
        <span className={styles.axisLabelSection}>Hz</span>
      </div>
      <div className={styles.dummyBoxForStickyHeader} />
      <AudioTrackViewport
        rows={audioViewportRows}
        getViewportRect={getAudioViewportRect}
        width={width}
        rowHeight={height}
        imageHeight={imgHeight}
        getScrollTop={getViewportScrollTop}
        startSec={startSec}
        pxPerSec={pxPerSec}
        maxTrackHz={maxTrackHz}
        freqScale={freqScale}
        hzRange={hzRange}
        ampRange={ampRange}
        blend={blend}
        selectedTrackIds={selectedTrackIds}
        isLoading={isLoading}
        isPlaying={!!player.isPlaying}
        getPlayheadSec={getPlayheadSec}
        registerRenderRequest={registerAudioViewportRenderRequest}
        onFirstRender={props.onFirstRender}
        metadata={metadata}
        layoutRevision={viewportLayoutRevision}
      />
      {trackIdsWithFileDropIndicator.map((id) => {
        if (id === -1) {
          return (
            <div
              key="file_drop_indicator_right"
              className={styles.fileDropIndicator}
              style={{ height: FILE_DROP_INDICATOR_HEIGHT }}
            />
          );
        }
        const channels = channelsByTrack.get(id);
        const errorBox = erroredTrackIds.includes(id) ? (
          <ErrorBox
            trackId={id}
            message={props.reloadErrors?.[id]}
            width={width}
            handleReload={async (trackId) => {
              await reloadTracks([trackId]);
            }}
            handleIgnore={channels?.length ? ignoreError : undefined}
            handleClose={async (trackId) => {
              await removeTracks([trackId]);
            }}
          />
        ) : null;
        if (channels?.length === 0) {
          return (
            <div
              key={id}
              className={styles.trackRight}
              style={{ height, justifyContent: "flex-start" }}
            >
              {errorBox}
            </div>
          );
        }
        return (
          <div key={`${id}`} className={styles.trackRight}>
            {channels?.map((source) => {
              return (
                <div key={channelKey(source)} className={styles.chCanvases} role="presentation">
                  <div
                    className={styles.audioTrackPlaceholder}
                    style={{ width, height: imgHeight }}
                  />
                  <div
                    className={styles.trackOutlineSpacer}
                    style={{ width: OVERVIEW_TRACK_BORDER_WIDTH }}
                  />
                  {errorBox}
                  <AmpAxis
                    listenEdit={props.listenEdit}
                    keyboardActions={!props.listenEdit}
                    id={id}
                    height={height}
                    markersAndLength={ampMarkersAndLength}
                    ampRange={ampRange}
                    setAmpRange={setAmpRangeIfNotSame}
                    resetAmpRange={resetAmpRange}
                    enableInteraction={blend < 1}
                  />
                  <FreqAxis
                    listenEditLower={props.listenEditLower}
                    listenEditUpper={props.listenEditUpper}
                    keyboardActions={!props.listenEditLower}
                    id={id}
                    height={height}
                    markersAndLength={freqMarkersAndLength}
                    maxTrackHz={maxTrackHz}
                    freqScale={freqScale}
                    hzRange={hzRange}
                    setHzRange={setHzRangeIfNotSame}
                    resetHzRange={resetHzRange}
                    enableInteraction={blend > 0}
                  />
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );

  const overviewChannels = useMemo(() => {
    if (overviewTrackId === null) return [];
    return channelsByTrack.get(overviewTrackId) || [];
  }, [overviewTrackId, channelsByTrack]);
  return (
    <div className={`flex-container-column ${styles.mainViewerWrapper}`}>
      {trackIds.length && maxTrackSec > 0 ? (
        <Overview
          metadata={metadata}
          audioRevision={
            overviewTrackId === null ? 0 : (props.tracks.get(overviewTrackId)?.audioRevision ?? 0)
          }
          trackId={overviewChannels.length ? overviewTrackId : null}
          channels={overviewChannels}
          maxTrackSec={maxTrackSec}
          startSec={startSec}
          lensDurationSec={width / pxPerSec}
          moveLens={moveLens}
          resizeLensLeft={resizeLensLeft}
          resizeLensRight={resizeLensRight}
          resetLens={resetTimeAxis}
        />
      ) : null}
      <div
        className={`flex-container-row flex-item-auto ${styles.MainViewer}`}
        ref={mainViewerElemCallback}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        role="presentation"
      >
        <SplitView
          ref={splitViewElem}
          initialDividerWidth={initialPosition?.dividerWidth}
          onDividerChange={(dividerWidth) => onPosition?.({ dividerWidth })}
          left={leftPane}
          right={rightPane}
          contentOverlay={overviewTrackOutline}
          setCanvasWidth={setCanvasWidth}
          onVerticalViewportChange={onVerticalViewportChange}
          onVerticalViewportResize={onVerticalViewportResize}
        />
        {player.isPlaying && (
          <Locator // on time axis
            width={width}
            layoutRevision={viewportLayoutRevision}
            locatorStyle="playhead"
            getLineTopBottom={getTimeAxisPlayheadTopBottom}
            getBoundingLeftWidthTop={getTimeAxisBoundingLeftWidthTop}
            calcLocatorPos={calcPlayheadPos}
          />
        )}
        <Locator
          ref={selectLocatorElem}
          width={width}
          layoutRevision={viewportLayoutRevision}
          redrawOnChange={cursorSec === undefined ? undefined : [cursorSec, startSec, pxPerSec]}
          locatorStyle="selection"
          getLineTopBottom={getSelectLocatorTopBottom}
          getBoundingLeftWidthTop={getTimeAxisBoundingLeftWidthTop}
          calcLocatorPos={calcSelectLocatorPos}
        />
        <ColorMap
          height={colorMapHeight}
          colorBarHeight={colorBarHeight}
          setHeight={setColorMapHeight}
          markersAndLength={dBMarkersAndLength}
          mindB={minMaxdB.mindB}
          maxdB={minMaxdB.maxdB}
        />
      </div>
    </div>
  );
}

export default MainViewer;
