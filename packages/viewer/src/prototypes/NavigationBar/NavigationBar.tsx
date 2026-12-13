import React, { useEffect, useMemo, useRef } from "react";
import useEvent from "react-use-event-hook";
import WasmAPI from "../../api/wasm-wrapper";
import FloatingUserInput from "../../modules/FloatingUserInput";
import styles from "./NavigationBar.module.scss";
import rewindBackIcon from "./rewind-back.svg";
import rewindForwardIcon from "./rewind-forward.svg";
import skipToBeginningIcon from "./skip-to-beginning.svg";

type NavigationBarProps = {
  player: {
    selectSecRef: React.RefObject<number>;
    setSelectSec: (sec: number) => void;
    isPlaying?: boolean;
    positionSecRef?: React.RefObject<number>;
    seek?: (sec: number) => void;
    jump: (sec: number) => void;
    rewindToFront: () => void;
  };
  isTrackEmpty: boolean;
  jumpSec: number;
  cursorSec?: number;
  playButton?: React.ReactNode;
  children?: React.ReactNode;
};

export default function NavigationBar({
  player,
  isTrackEmpty,
  jumpSec,
  cursorSec,
  playButton,
  children,
}: NavigationBarProps) {
  const prevPosSecRef = useRef<number>(0);
  const posInputElem = useRef<FloatingUserInputElement | null>(null);

  const requestRef = useRef<number>(0);
  const updatePosLabelRef = useRef<(() => Promise<void>) | null>(null);
  const updatePosLabel = useEvent(async () => {
    const positionSec =
      (player.isPlaying ? player.positionSecRef?.current : player.selectSecRef.current) ?? 0;
    if (
      posInputElem.current !== null &&
      !posInputElem.current.isEditing() &&
      Math.abs(prevPosSecRef.current - positionSec) > 1e-4
    ) {
      const positionLabel = WasmAPI.secondsToLabel(positionSec);
      posInputElem.current.setValue(positionLabel);
      prevPosSecRef.current = positionSec;
    }
    if (updatePosLabelRef.current)
      requestRef.current = requestAnimationFrame(updatePosLabelRef.current);
  });

  useEffect(() => {
    if (cursorSec !== undefined) {
      void updatePosLabel();
      return;
    }
    updatePosLabelRef.current = updatePosLabel;
    requestRef.current = requestAnimationFrame(updatePosLabelRef.current);
    return () => cancelAnimationFrame(requestRef.current);
  }, [updatePosLabel, cursorSec]);

  const onEndEditing = useEvent(async (v: string | null) => {
    if (cursorSec !== undefined) posInputElem.current?.setValue(WasmAPI.secondsToLabel(cursorSec));
    if (v === null) return;
    const sec = WasmAPI.timeLabelToSeconds(v);
    if (Number.isNaN(sec)) return;
    if (player.isPlaying) player.seek?.(sec);
    else player.setSelectSec(sec);
  });

  const floatingInputStyle: React.CSSProperties | undefined = useMemo(
    () => (isTrackEmpty ? { pointerEvents: "none" } : undefined),
    [isTrackEmpty],
  );

  return (
    <div className={`flex-container-row ${styles.PlayerControl}`}>
      <FloatingUserInput
        ref={posInputElem}
        className={styles.positionInput}
        value={WasmAPI.secondsToLabel(cursorSec ?? player.positionSecRef?.current ?? 0)}
        onEndEditing={onEndEditing}
        hidden={false}
        focusOnShow={false}
        style={floatingInputStyle}
      />
      <div className={styles.playerButton}>
        <button type="button" aria-label="Go to beginning" onClick={player.rewindToFront}>
          <img src={skipToBeginningIcon} alt="skip to beginning icon" />
        </button>
        <button
          type="button"
          aria-label={`Back ${jumpSec} s`}
          onClick={() => player.jump(-jumpSec)}
        >
          <img src={rewindBackIcon} alt="rewind back icon" />
        </button>
        {playButton}
        <button
          type="button"
          aria-label={`Forward ${jumpSec} s`}
          onClick={() => player.jump(jumpSec)}
        >
          <img src={rewindForwardIcon} alt="rewind forward icon" />
        </button>
      </div>
      {children}
    </div>
  );
}
