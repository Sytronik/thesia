import React, { useContext } from "react";
import BackendAPI from "src/api";
import { Player } from "src/hooks/usePlayer";
import FloatRangeInput from "@thesia/viewer/modules/FloatRangeInput";
import NavigationBar from "@thesia/viewer/prototypes/NavigationBar/NavigationBar";
import styles from "./PlayerControl.module.scss";
import playIcon from "src/assets/buttons/play.svg";
import pauseIcon from "src/assets/buttons/pause.svg";
import volumeIcon from "src/assets/buttons/volume.svg";
import { MIN_VOLUME_dB } from "@thesia/viewer/prototypes/constants/tracks";
import { BackendConstantsContext } from "src/contexts";

type PlayerControlProps = {
  player: Player;
  isTrackEmpty: boolean;
};

function PlayerControl(props: PlayerControlProps) {
  const { player, isTrackEmpty } = props;
  const { PLAY_JUMP_SEC } = useContext(BackendConstantsContext);
  return (
    <NavigationBar
      player={player}
      isTrackEmpty={isTrackEmpty}
      jumpSec={PLAY_JUMP_SEC}
      playButton={
        <button type="button" onClick={player.togglePlay}>
          <img
            src={playIcon}
            alt="play button icon"
            style={{ display: player.isPlaying ? "none" : "inline-block" }}
          />
          <img
            src={pauseIcon}
            alt="pause button icon"
            style={{ display: player.isPlaying ? "inline-block" : "none" }}
          />
        </button>
      }
    >
      <img src={volumeIcon} alt="volume icon" className={styles.volumeIcon} />
      <FloatRangeInput
        id="volumeRangeInput"
        className={styles.volumeRangeInput}
        unit="dB"
        min={MIN_VOLUME_dB}
        max={0}
        step={0.1}
        precision={1}
        initialValue={0.0}
        doubleClickValue={0.0}
        onChangeValue={BackendAPI.setVolumedB}
      />
    </NavigationBar>
  );
}

export default React.memo(PlayerControl);
