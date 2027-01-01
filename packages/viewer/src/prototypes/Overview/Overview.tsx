import React, { useRef, useEffect, useMemo, useCallback, useContext } from "react";
import useEvent from "react-use-event-hook";

import { DevicePixelRatioContext } from "../../contexts";
import styles from "./Overview.module.scss";
import { OVERVIEW_LENS_STYLE, OVERVIEW_MAX_CH } from "@thesia/viewer/prototypes/constants/tracks";
import Draggable, { CursorStateInfo } from "@thesia/viewer/modules/Draggable";
import OverviewWaveformViewport from "./OverviewWaveformViewport";

const { OUT_LENS_FILL_STYLE, LENS_STROKE_STYLE, LINE_WIDTH, RESIZE_CURSOR } = OVERVIEW_LENS_STYLE;

const THICKNESS = 3;

type OverviewProps = {
  trackId: number | null;
  channels: TrackChannels;
  maxTrackSec: number;
  startSec: number;
  lensDurationSec: number;
  moveLens: (sec: number, anchorRatio: number) => void;
  resizeLensLeft: (sec: number) => void;
  resizeLensRight: (sec: number) => void;
  resetLens: () => void;
  metadata: import("../../modules/renderMetadata").MetadataMap;
  audioRevision: number;
};

type OverviewCursorState = "left" | "right" | "inlens" | "outlens";

function Overview(props: OverviewProps) {
  const {
    trackId,
    channels: _channels,
    maxTrackSec,
    startSec,
    lensDurationSec,
    moveLens,
    resizeLensLeft,
    resizeLensRight,
    resetLens,
    metadata,
    audioRevision,
  } = props;
  const channels = useMemo(() => _channels.slice(0, OVERVIEW_MAX_CH), [_channels]);
  const devicePixelRatio = useContext(DevicePixelRatioContext);
  const lensElem = useRef<HTMLCanvasElement>(null);

  const lensCtxRef = useRef<CanvasRenderingContext2D | null>(null);

  const drawLens = useCallback(() => {
    const ctx = lensCtxRef.current;
    if (!lensElem.current || !ctx) return;
    // The canvas extends one stroke beyond the waveform on every side.
    const width = lensElem.current.clientWidth - 2 * LINE_WIDTH;
    const height = lensElem.current.clientHeight - 2 * LINE_WIDTH;
    const pxPerSec = width / Math.max(maxTrackSec, 1e-8);
    const left = startSec * pxPerSec;
    const right = Math.min(width, (startSec + lensDurationSec) * pxPerSec);
    ctx.clearRect(-LINE_WIDTH, -LINE_WIDTH, width + 2 * LINE_WIDTH, height + 2 * LINE_WIDTH);
    ctx.fillRect(0, 0, left, height);
    ctx.fillRect(right, 0, width - right, height);
    ctx.beginPath();
    ctx.roundRect(
      left - LINE_WIDTH / 2,
      -LINE_WIDTH / 2,
      right - left + LINE_WIDTH,
      height + LINE_WIDTH,
      LINE_WIDTH / 2,
    );
    ctx.stroke();
  }, [maxTrackSec, lensDurationSec, startSec]);

  const drawLensRef = useRef(drawLens);
  useEffect(() => {
    drawLensRef.current = drawLens;
    // Request a redraw only when the draw function or its dependencies change
    const requestId = requestAnimationFrame(() => {
      // Ensure drawRef.current exists and call it
      if (drawLensRef.current) drawLensRef.current();
    });

    // Cleanup function to cancel the frame if the component unmounts
    // or if dependencies change again before the frame executes
    return () => cancelAnimationFrame(requestId);
  }, [drawLens]);

  const resizeObserverCallback = useEvent(() => {
    if (!lensElem.current) return;
    lensElem.current.width = lensElem.current.clientWidth * devicePixelRatio;
    lensElem.current.height = lensElem.current.clientHeight * devicePixelRatio;
    const lensCtx = lensElem.current.getContext("2d", { desynchronized: true });
    lensCtxRef.current = lensCtx;
    if (!lensCtx) return;
    lensCtx.scale(devicePixelRatio, devicePixelRatio);
    lensCtx.translate(LINE_WIDTH, LINE_WIDTH);
    lensCtx.lineWidth = LINE_WIDTH;
    lensCtx.fillStyle = OUT_LENS_FILL_STYLE;
    lensCtx.strokeStyle = LENS_STROKE_STYLE;
    drawLens();
  });

  useEffect(() => {
    const observer = new ResizeObserver(resizeObserverCallback);
    if (lensElem.current) observer.observe(lensElem.current);
    return () => observer.disconnect();
  }, [resizeObserverCallback, devicePixelRatio]);

  const calcSecFromX = useEvent((cursorX: number, rect: DOMRect) => {
    const ratioX = cursorX / rect.width;
    return ratioX * maxTrackSec;
  });

  const getInfoForResize = useCallback(
    (resizeLensFunc: (sec: number) => void) => ({
      cursor: RESIZE_CURSOR,
      cursorClassNameForBody: "colResizeCursor",
      handleDragging: (
        _cursorState: OverviewCursorState,
        cursorX: number,
        _anchorValue: number,
        rect: DOMRect,
      ) => {
        resizeLensFunc(calcSecFromX(cursorX, rect));
      },
    }),
    [calcSecFromX],
  );

  const infoForInOutLens: CursorStateInfo<OverviewCursorState, number> = useMemo(
    () => ({
      cursor: "text",
      cursorClassNameForBody: "textCursor",
      handleDragging: (
        _: OverviewCursorState,
        cursorX: number,
        anchorValue: number,
        rect: DOMRect,
      ) => {
        moveLens(calcSecFromX(cursorX, rect), anchorValue);
      },
    }),
    [moveLens, calcSecFromX],
  );

  const cursorStateInfos: Map<
    OverviewCursorState,
    CursorStateInfo<OverviewCursorState, number>
  > = useMemo(
    () =>
      new Map([
        ["left", getInfoForResize(resizeLensLeft)],
        ["right", getInfoForResize(resizeLensRight)],
        ["inlens", infoForInOutLens],
        ["outlens", infoForInOutLens],
      ]),
    [resizeLensLeft, resizeLensRight, getInfoForResize, infoForInOutLens],
  );

  const determineCursorStates = useEvent((cursorX: number, rect: DOMRect) => {
    const pxPerSec = rect.width / Math.max(maxTrackSec, 1e-8);
    const lensStartX = Math.round(startSec * pxPerSec);
    const lensEndX = Math.round((startSec + lensDurationSec) * pxPerSec);
    if (lensStartX - THICKNESS <= cursorX && cursorX <= lensStartX + THICKNESS) {
      return "left";
    }
    if (lensStartX + THICKNESS < cursorX && cursorX < lensEndX - THICKNESS) {
      return "inlens";
    }
    if (lensEndX - THICKNESS <= cursorX && cursorX <= lensEndX + THICKNESS) {
      return "right";
    }
    return "outlens";
  });

  const calcDragAnchor = useEvent(
    (cursorState: OverviewCursorState, cursorPos: number, rect: DOMRect) => {
      if (cursorState === "inlens") {
        const sec = calcSecFromX(cursorPos, rect);
        return (sec - startSec) / lensDurationSec;
      }
      return 0.5;
    },
  );

  return (
    <div className={styles.Overview} role="navigation">
      <OverviewWaveformViewport
        trackId={trackId}
        channels={channels}
        maxTrackSec={maxTrackSec}
        metadata={metadata}
        audioRevision={audioRevision}
        className={styles.OverviewBackground}
      />
      <Draggable
        cursorStateInfos={cursorStateInfos}
        calcCursorPos="x"
        determineCursorStates={determineCursorStates}
        calcDragAnchor={calcDragAnchor}
        dragAnchorDefault={0.5}
      >
        <canvas
          className={styles.OverviewLens}
          ref={lensElem}
          style={{
            display: trackId !== null ? "block" : "none",
            inset: -LINE_WIDTH,
            width: `calc(100% + ${2 * LINE_WIDTH}px)`,
            height: `calc(100% + ${2 * LINE_WIDTH}px)`,
          }}
          onClick={(e) => {
            if (e.altKey && e.button === 0) {
              resetLens();
            }
          }}
        />
      </Draggable>
    </div>
  );
}

export default React.memo(Overview);
