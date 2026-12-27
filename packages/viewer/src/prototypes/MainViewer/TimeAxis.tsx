import React, { forwardRef, useMemo } from "react";
import useEvent from "react-use-event-hook";
import WasmAPI, { type Markers } from "../../api/wasm-wrapper";
import AxisCanvas from "../../modules/AxisCanvas";
import Draggable, { CursorStateInfo } from "../../modules/Draggable";
import { HORIZONTAL_AXIS_PADDING, TIME_CANVAS_HEIGHT, TIME_MARKER_POS } from "../constants/tracks";

type TimeAxisProps = {
  width: number;
  markersAndLength: [Markers, number];
  shiftWhenResize: boolean;
  startSec: number;
  pxPerSec: number;
  moveLens: (sec: number, dragAnchor: number) => void;
  resetTimeAxis: () => void;
  enableInteraction: boolean;
  onClickWithoutMods: (e: React.MouseEvent) => void;
};
type TimeAxisCursorState = "drag";
type TimeAxisDragAnchor = {
  cursorRatio: number;
  sec: number;
};
const DEFAULT_DRAG_ANCHOR: TimeAxisDragAnchor = { cursorRatio: 0, sec: 0 };
const determineCursorStates: () => "drag" = () => "drag";

const TimeAxis = forwardRef((props: TimeAxisProps, ref) => {
  const {
    width,
    markersAndLength,
    shiftWhenResize,
    startSec,
    pxPerSec,
    moveLens,
    resetTimeAxis,
    enableInteraction,
    onClickWithoutMods: onClickWithoutMods,
  } = props;
  const calcDragAnchor = useEvent(
    (_cursorState: TimeAxisCursorState, cursorPos: number, rect: DOMRect) => {
      const cursorRatio = cursorPos / rect.width;
      const sec = startSec + (cursorRatio * rect.width) / pxPerSec;
      return { cursorRatio, sec } as TimeAxisDragAnchor;
    },
  );

  const handleDragging = useEvent(
    (
      _cursorState: TimeAxisCursorState,
      cursorPos: number,
      dragAnchorValue: TimeAxisDragAnchor,
      rect: DOMRect,
    ) => {
      const cursorRatio = cursorPos / rect.width;
      const { cursorRatio: anchorRatio, sec: anchorSec } = dragAnchorValue;
      const sec = anchorSec - ((cursorRatio - anchorRatio) * rect.width) / pxPerSec;
      moveLens(sec, anchorRatio);
    },
  );

  const cursorStateInfos: Map<
    TimeAxisCursorState,
    CursorStateInfo<TimeAxisCursorState, TimeAxisDragAnchor>
  > = useMemo(
    () =>
      new Map([["drag", { cursor: "text", cursorClassNameForBody: "textCursor", handleDragging }]]),
    [handleDragging],
  );

  const onClick = useEvent((e: React.MouseEvent) => {
    if (!enableInteraction) return;
    if (e.altKey && e.button === 0 && e.detail === 1) resetTimeAxis();
    else onClickWithoutMods(e);
  });

  const formatTooltip = useEvent((axisPosition: number) => {
    const markers = markersAndLength[0];
    const formatDisplay = markers[markers.length - 1]?.[1] ?? "ss";
    const tooltipFormatDisplay = formatDisplay.includes(".")
      ? `${formatDisplay}x`
      : `${formatDisplay}.x`;
    const label = WasmAPI.formatTimeAxisTooltip(
      startSec + axisPosition / pxPerSec,
      tooltipFormatDisplay,
    );
    return formatDisplay.startsWith("ss") ? `${label} s` : label;
  });

  const axis = (
    <AxisCanvas
      id={0}
      ref={ref}
      key="time-axis"
      width={width}
      height={TIME_CANVAS_HEIGHT}
      axisPadding={HORIZONTAL_AXIS_PADDING}
      markerPos={TIME_MARKER_POS}
      markersAndLength={markersAndLength}
      direction="H"
      className="timeRuler"
      shiftWhenResize={shiftWhenResize}
      onClick={onClick}
      formatTooltip={formatTooltip}
    />
  );

  return enableInteraction ? (
    <Draggable
      cursorStateInfos={cursorStateInfos}
      calcCursorPos="x"
      determineCursorStates={determineCursorStates}
      calcDragAnchor={calcDragAnchor}
      dragAnchorDefault={DEFAULT_DRAG_ANCHOR}
    >
      {axis}
    </Draggable>
  ) : (
    axis
  );
});

TimeAxis.displayName = "TimeAxis";

export default React.memo(TimeAxis);
