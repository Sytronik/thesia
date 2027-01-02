import React, { useMemo, useRef } from "react";
import useEvent from "react-use-event-hook";
import usePlaybackFrame from "../../hooks/usePlaybackFrame";
import WasmAPI from "../../api/wasm-wrapper";
import FloatingUserInput from "../../modules/FloatingUserInput";
import FloatRangeInput from "../../modules/FloatRangeInput";
import { MIN_VOLUME_dB } from "../constants/tracks";
import BlendControl, { type BlendControlProps } from "./BlendControl";
import playIcon from "./play.svg";
import pauseIcon from "./pause.svg";
import volumeIcon from "./volume.svg";
import styles from "./TopBar.module.scss";
import rewindBackIcon from "./rewind-back.svg";
import rewindForwardIcon from "./rewind-forward.svg";
import skipToBeginningIcon from "./skip-to-beginning.svg";

export type TopBarProps = {
  blendControl: BlendControlProps;
  controlsVisible: boolean;
  onToggleControls: () => void;
  player: {
    selectSecRef: React.RefObject<number>;
    setSelectSec: (sec: number) => void;
    isPlaying: boolean;
    togglePlay: () => void;
    positionSecRef: React.RefObject<number>;
    seek: (sec: number) => void;
    jump: (sec: number) => void;
    rewindToFront: () => void;
  };
  isTrackEmpty: boolean;
  jumpSec: number;
  cursorSec?: number;
  canPlay?: boolean;
  initialVolume_dB?: number;
  onVolumeChange: (volume_dB: number) => void;
};

export default function TopBar({
  blendControl,
  controlsVisible,
  onToggleControls,
  player,
  isTrackEmpty,
  jumpSec,
  cursorSec,
  canPlay = !isTrackEmpty,
  initialVolume_dB = 0,
  onVolumeChange,
}: TopBarProps) {
  const prevPosSecRef = useRef<number>(NaN);
  const posInputElem = useRef<FloatingUserInputElement | null>(null);

  usePlaybackFrame(player.isPlaying, cursorSec, () => {
    const positionSec = player.isPlaying
      ? player.positionSecRef.current
      : player.selectSecRef.current;
    if (
      posInputElem.current !== null &&
      !posInputElem.current.isEditing() &&
      prevPosSecRef.current !== positionSec
    ) {
      const positionLabel = WasmAPI.secondsToLabel(positionSec);
      posInputElem.current.setValue(positionLabel);
      prevPosSecRef.current = positionSec;
    }
  });

  const onEndEditing = useEvent((v: string | null) => {
    prevPosSecRef.current = NaN;
    posInputElem.current?.setValue(
      WasmAPI.secondsToLabel(
        player.isPlaying ? player.positionSecRef.current : player.selectSecRef.current,
      ),
    );
    if (v === null) return;
    const sec = WasmAPI.timeLabelToSeconds(v);
    if (Number.isNaN(sec)) return;
    if (player.isPlaying) player.seek(sec);
    else player.setSelectSec(sec);
  });

  const floatingInputStyle: React.CSSProperties | undefined = useMemo(
    () => (isTrackEmpty ? { pointerEvents: "none" } : undefined),
    [isTrackEmpty],
  );

  const toggleLabel = controlsVisible ? "Hide controls" : "Show controls";
  return (
    <div className={`flex-container-row ${styles.TopBar}`}>
      <button
        type="button"
        className={styles.controlsToggle}
        aria-label={toggleLabel}
        title={toggleLabel}
        aria-controls="control-panel"
        aria-expanded={controlsVisible}
        onClick={onToggleControls}
      >
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
        >
          <path d="M2 3h3.25m2.5 0H14M2 8h7.25m2.5 0H14M2 13h1.25m2.5 0H14" />
          <circle cx="6.5" cy="3" r="1.25" />
          <circle cx="10.5" cy="8" r="1.25" />
          <circle cx="4.5" cy="13" r="1.25" />
        </svg>
      </button>
      <FloatingUserInput
        ref={posInputElem}
        className={styles.positionInput}
        value={WasmAPI.secondsToLabel(cursorSec ?? 0)}
        onEndEditing={onEndEditing}
        hidden={false}
        focusOnShow={false}
        style={floatingInputStyle}
      />
      <div className={styles.playerButton}>
        <button
          type="button"
          aria-label="Go to beginning"
          disabled={isTrackEmpty}
          onClick={player.rewindToFront}
        >
          <img src={skipToBeginningIcon} alt="skip to beginning icon" />
        </button>
        <button
          type="button"
          aria-label={`Back ${jumpSec} s`}
          disabled={isTrackEmpty}
          onClick={() => player.jump(-jumpSec)}
        >
          <img src={rewindBackIcon} alt="rewind back icon" />
        </button>
        <button
          type="button"
          aria-label={player.isPlaying ? "Pause" : "Play"}
          title={player.isPlaying ? "Pause (Space)" : "Play (Space)"}
          disabled={!canPlay}
          onClick={player.togglePlay}
        >
          <img src={player.isPlaying ? pauseIcon : playIcon} alt="" />
        </button>
        <button
          type="button"
          aria-label={`Forward ${jumpSec} s`}
          disabled={isTrackEmpty}
          onClick={() => player.jump(jumpSec)}
        >
          <img src={rewindForwardIcon} alt="rewind forward icon" />
        </button>
      </div>
      <div className={styles.volume}>
        <img src={volumeIcon} alt="volume icon" className={styles.volumeIcon} />
        <FloatRangeInput
          id="volumeRangeInput"
          className={styles.volumeRangeInput}
          unit="dB"
          min={MIN_VOLUME_dB}
          max={0}
          step={0.1}
          precision={1}
          initialValue={initialVolume_dB}
          doubleClickValue={0.0}
          onChangeValue={onVolumeChange}
        />
      </div>
      <BlendControl {...blendControl} />
    </div>
  );
}
