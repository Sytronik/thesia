import React, { useMemo, useRef } from "react";
import useEvent from "react-use-event-hook";
import usePlaybackFrame from "../../hooks/usePlaybackFrame";
import WasmAPI from "../../api/wasm-wrapper";
import FloatingUserInput from "../../modules/FloatingUserInput";
import FloatRangeInput from "../../modules/FloatRangeInput";
import { MIN_VOLUME_dB } from "../constants/tracks";
import playIcon from "./play.svg";
import pauseIcon from "./pause.svg";
import volumeIcon from "./volume.svg";
import styles from "./NavigationBar.module.scss";
import rewindBackIcon from "./rewind-back.svg";
import rewindForwardIcon from "./rewind-forward.svg";
import skipToBeginningIcon from "./skip-to-beginning.svg";

type NavigationBarProps = {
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

export default function NavigationBar({
  player,
  isTrackEmpty,
  jumpSec,
  cursorSec,
  canPlay = !isTrackEmpty,
  initialVolume_dB = 0,
  onVolumeChange,
}: NavigationBarProps) {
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

  return (
    <div className={`flex-container-row ${styles.PlayerControl}`}>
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
          onClick={() => player.jump(jumpSec)}
        >
          <img src={rewindForwardIcon} alt="rewind forward icon" />
        </button>
      </div>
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
  );
}
