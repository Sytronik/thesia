import React, { useEffect, useMemo, useRef, useState } from "react";
import useEvent from "react-use-event-hook";
import WasmAPI, { type Markers } from "../../api/wasm-wrapper";
import AxisCanvas from "../../modules/AxisCanvas";
import { getAxisHeight, getAxisPos } from "../../modules/axis-canvas-utils";
import styles from "../../modules/AxisCanvas.module.scss";
import Draggable, { CursorStateInfo } from "../../modules/Draggable";
import FloatingUserInput from "../../modules/FloatingUserInput";
import {
  FREQ_CANVAS_WIDTH,
  FREQ_MARKER_POS,
  MIN_HZ_RANGE,
  VERTICAL_AXIS_PADDING,
} from "../constants/tracks";

import type { FreqScale } from "../../api/host";

export type FreqAxisProps = {
  id: number;
  height: number;
  markersAndLength: [Markers, number];
  maxTrackHz: number;
  freqScale: FreqScale;
  hzRange: [number, number];
  setHzRange: (hzRange: [number, number]) => void;
  resetHzRange: () => void;
  enableInteraction: boolean;
  keyboardActions?: boolean;
  listenEditLower?: (id: number, edit: () => void) => Promise<() => void>;
  listenEditUpper?: (id: number, edit: () => void) => Promise<() => void>;
};

type FreqAxisCursorState = "control-max-hz" | "shift-hz-range" | "control-min-hz";
const determineCursorStates = (cursorPos: number, rect: DOMRect) => {
  if (cursorPos < rect.height / 3) return "control-max-hz";
  if (cursorPos < (rect.height * 2) / 3) return "shift-hz-range";
  return "control-min-hz";
};

type FreqAxisDragAnchor = {
  cursorAxisPos: number;
  hzRange: [number, number];
  zeroHzPos?: number;
  maxTrackHzPos?: number;
};
const DEFAULT_DRAG_ANCHOR: FreqAxisDragAnchor = {
  cursorAxisPos: 0.0,
  hzRange: [0, Infinity],
};

function FreqAxis(props: FreqAxisProps) {
  const {
    id,
    height,
    markersAndLength,
    maxTrackHz,
    freqScale,
    hzRange,
    setHzRange,
    resetHzRange,
    enableInteraction,
  } = props;
  const { keyboardActions, listenEditLower, listenEditUpper } = props;
  const [minHzEditButton, setMinHzEditButton] = useState<HTMLButtonElement>();
  const [minHzInputHidden, setMinHzInputHidden] = useState(true);
  const [maxHzEditButton, setMaxHzEditButton] = useState<HTMLButtonElement>();
  const [maxHzInputHidden, setMaxHzInputHidden] = useState(true);
  const cursorStateRef = useRef<FreqAxisCursorState>("shift-hz-range");

  const clampMaxHz = (maxHz: number, minHz: number) => {
    if (maxHz > maxTrackHz) return Infinity;
    return Math.max(maxHz, minHz + MIN_HZ_RANGE);
  };
  const clampMinHz = (minHz: number, maxHz: number) => {
    return Math.min(Math.max(minHz, 0), Math.max(0, Math.min(maxHz, maxTrackHz) - MIN_HZ_RANGE));
  };

  const calcDragAnchor = useEvent(
    async (cursorState: FreqAxisCursorState, cursorPos: number, rect: DOMRect) => {
      const cursorAxisPos = getAxisPos(cursorPos);
      if (cursorState === "shift-hz-range") {
        const axisHeight = getAxisHeight(rect);
        const [zeroHzPos, maxTrackHzPos] = await Promise.all([
          WasmAPI.freqHzToPos(freqScale, 0, axisHeight, hzRange[0], hzRange[1], maxTrackHz),
          WasmAPI.freqHzToPos(
            freqScale,
            maxTrackHz,
            axisHeight,
            hzRange[0],
            hzRange[1],
            maxTrackHz,
          ),
        ]);
        return { cursorAxisPos, hzRange, zeroHzPos, maxTrackHzPos } as FreqAxisDragAnchor;
      }
      return { cursorAxisPos: getAxisPos(cursorPos), hzRange } as FreqAxisDragAnchor;
    },
  );

  const handleDragging = useEvent(
    (
      cursorState: FreqAxisCursorState,
      cursorPos: number,
      dragAnchorValue: FreqAxisDragAnchor,
      rect: DOMRect,
    ) => {
      const { cursorAxisPos: anchorAxisPos, hzRange: anchorHzRange } = dragAnchorValue;
      const axisHeight = getAxisHeight(rect);
      const cursorAxisPos = getAxisPos(cursorPos);
      let newHzRange = [anchorHzRange[0], anchorHzRange[1]];
      switch (cursorState) {
        case "control-max-hz": {
          const anchorRelFreq = 1 - anchorAxisPos / axisHeight;
          const cursorRelFreq = Math.max(1 - cursorAxisPos / axisHeight, 0);
          const newMaxRelFreq = anchorRelFreq / cursorRelFreq;
          const newMaxAxisPos = (1 - newMaxRelFreq) * axisHeight;
          const maxHz = WasmAPI.freqPosToHz(
            freqScale,
            newMaxAxisPos,
            axisHeight,
            anchorHzRange[0],
            anchorHzRange[1],
            maxTrackHz,
          );
          newHzRange[1] = clampMaxHz(maxHz, anchorHzRange[0]);
          break;
        }
        case "control-min-hz": {
          const minHz = WasmAPI.freqPosToHz(
            freqScale,
            anchorAxisPos,
            Math.max(cursorAxisPos, 1),
            anchorHzRange[0],
            anchorHzRange[1],
            maxTrackHz,
          );
          newHzRange[0] = clampMinHz(minHz, anchorHzRange[1]);
          break;
        }
        case "shift-hz-range": {
          const shift = anchorAxisPos - cursorAxisPos;
          let minHzPos = axisHeight + shift;
          let maxHzPos = shift;
          const zeroHzPos = dragAnchorValue.zeroHzPos ?? axisHeight;
          const maxTrackHzPos = dragAnchorValue.maxTrackHzPos ?? 0;
          if (minHzPos > zeroHzPos) {
            maxHzPos -= minHzPos - zeroHzPos;
            minHzPos = zeroHzPos;
          }
          if (maxHzPos < maxTrackHzPos) {
            minHzPos += maxTrackHzPos - maxHzPos;
            maxHzPos = maxTrackHzPos;
          }
          if (minHzPos > zeroHzPos) {
            newHzRange = [0, Infinity];
            break;
          }
          newHzRange = [
            WasmAPI.freqPosToHz(
              freqScale,
              minHzPos,
              axisHeight,
              anchorHzRange[0],
              anchorHzRange[1],
              maxTrackHz,
            ),
            WasmAPI.freqPosToHz(
              freqScale,
              maxHzPos,
              axisHeight,
              anchorHzRange[0],
              anchorHzRange[1],
              maxTrackHz,
            ),
          ];
          break;
        }
        default:
          break;
      }
      setHzRange([newHzRange[0], newHzRange[1]]);
    },
  );

  const onWheel = useEvent((e: WheelEvent) => {
    if (!enableInteraction) return;
    if (e.altKey) {
      e.preventDefault();
      if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;

      // TODO: control minHz
      const maxHz = WasmAPI.freqPosToHz(
        freqScale,
        e.deltaY,
        500,
        hzRange[0],
        hzRange[1],
        maxTrackHz,
      );
      setHzRange([hzRange[0], clampMaxHz(maxHz, hzRange[0])]);
    }
  });

  const onClick = useEvent((e: React.MouseEvent) => {
    if (!enableInteraction) return;
    if (e.button === 0 && e.altKey && e.detail === 1) {
      e.preventDefault();
      resetHzRange();
    }
    if (e.button === 0 && e.detail === 2) {
      e.preventDefault();
      if (cursorStateRef.current === "control-max-hz") setMaxHzInputHidden(false);
      if (cursorStateRef.current === "control-min-hz") setMinHzInputHidden(false);
    }
    if ((e.button === 0 && e.detail === 1) || e.button !== 0) {
      setMinHzInputHidden(true);
      setMaxHzInputHidden(true);
    }
  });

  const formatTooltip = useEvent((axisPosition: number, axisLength: number) => {
    const label = WasmAPI.formatFrequencyAxisTooltip(
      (position) =>
        WasmAPI.freqPosToHz(freqScale, position, axisLength, hzRange[0], hzRange[1], maxTrackHz),
      axisPosition,
      axisLength,
    );
    return label.endsWith("k") ? `${label.slice(0, -1)} kHz` : `${label} Hz`;
  });

  const cursorStateInfos: Map<
    FreqAxisCursorState,
    CursorStateInfo<FreqAxisCursorState, FreqAxisDragAnchor>
  > = useMemo(
    () =>
      new Map([
        [
          "control-max-hz",
          {
            cursor: "n-resize",
            cursorClassNameForBody: "nResizeCursor",
            handleDragging,
          },
        ],
        [
          "shift-hz-range",
          {
            cursor: "row-resize",
            cursorClassNameForBody: "rowResizeCursor",
            handleDragging,
          },
        ],
        [
          "control-min-hz",
          {
            cursor: "s-resize",
            cursorClassNameForBody: "sResizeCursor",
            handleDragging,
          },
        ],
      ]),
    [handleDragging],
  );

  // Edit in Hz without a unit suffix. The parser also accepts typed k shorthand.
  const hzRangeLabel = hzRange.map((hz) => String(Math.round(Math.min(hz, maxTrackHz))));

  const onCursorStateChange = useEvent((cursorState) => {
    cursorStateRef.current = cursorState;
  });

  const onEndEditingFloatingInput = async (v: string | null, boundIdx: number) => {
    if (v !== null) {
      const hz = WasmAPI.freqLabelToHz(v);
      if (!Number.isNaN(hz)) {
        const newHzRange = [hzRange[0], hzRange[1]];
        newHzRange[boundIdx] =
          boundIdx === 0 ? clampMinHz(hz, newHzRange[1]) : clampMaxHz(hz, newHzRange[0]);
        setHzRange([newHzRange[0], newHzRange[1]]);
      }
    }
    if (boundIdx === 0) {
      setMinHzInputHidden(true);
      setMinHzEditButton(undefined);
    } else {
      setMaxHzInputHidden(true);
      setMaxHzEditButton(undefined);
    }
  };
  const onEndEditingMinHzInput = useEvent((v) => onEndEditingFloatingInput(v, 0));
  const onEndEditingMaxHzInput = useEvent((v) => onEndEditingFloatingInput(v, 1));

  useEffect(() => {
    const promiseUnlistenUpperLimit = listenEditUpper?.(id, () => setMaxHzInputHidden(false));
    const promiseUnlistenLowerLimit = listenEditLower?.(id, () => setMinHzInputHidden(false));
    return () => {
      promiseUnlistenUpperLimit?.then((unlistenFn) => unlistenFn());
      promiseUnlistenLowerLimit?.then((unlistenFn) => unlistenFn());
    };
  }, [id, listenEditLower, listenEditUpper]);

  const axisCanvas = (
    <>
      <FloatingUserInput
        value={hzRangeLabel[0]}
        onEndEditing={onEndEditingMinHzInput}
        hidden={minHzInputHidden}
        returnFocusTo={minHzEditButton}
        className={styles.minHzFloatingInput}
      />
      <FloatingUserInput
        value={hzRangeLabel[1]}
        onEndEditing={onEndEditingMaxHzInput}
        hidden={maxHzInputHidden}
        returnFocusTo={maxHzEditButton}
        className={styles.maxHzFloatingInput}
      />
      <AxisCanvas
        id={id}
        width={FREQ_CANVAS_WIDTH}
        height={height}
        axisPadding={VERTICAL_AXIS_PADDING}
        markerPos={FREQ_MARKER_POS}
        markersAndLength={markersAndLength}
        direction="V"
        className="freqAxis"
        endInclusive
        onWheel={onWheel}
        onClick={onClick}
        formatTooltip={formatTooltip}
      />
    </>
  );

  return (
    <div
      className={styles.freqAxisWrapper}
      data-vscode-context={
        keyboardActions && enableInteraction
          ? '{"preventDefaultContextMenuItems":true,"webviewSection":"freqAxis"}'
          : undefined
      }
    >
      {keyboardActions && enableInteraction && (
        <div className={styles.axisActions}>
          <button
            type="button"
            data-axis-action="editUpperHz"
            onClick={(e) => {
              setMaxHzEditButton(e.currentTarget);
              setMaxHzInputHidden(false);
            }}
          >
            Edit upper frequency limit
          </button>
          <button
            type="button"
            data-axis-action="editLowerHz"
            onClick={(e) => {
              setMinHzEditButton(e.currentTarget);
              setMinHzInputHidden(false);
            }}
          >
            Edit lower frequency limit
          </button>
          <button type="button" onClick={resetHzRange}>
            Reset frequency range
          </button>
        </div>
      )}
      {enableInteraction ? (
        <Draggable
          cursorStateInfos={cursorStateInfos}
          calcCursorPos="y"
          determineCursorStates={determineCursorStates}
          calcDragAnchor={calcDragAnchor}
          dragAnchorDefault={DEFAULT_DRAG_ANCHOR}
          onCursorStateChange={onCursorStateChange}
        >
          {axisCanvas}
        </Draggable>
      ) : (
        axisCanvas
      )}
    </div>
  );
}

export default React.memo(FreqAxis);
