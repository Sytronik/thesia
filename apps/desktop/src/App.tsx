import { useBlend } from "@thesia/viewer/hooks/useBlend";
import { cleanupListener } from "./lib/listener";
import { useContext, useEffect, useMemo, useRef } from "react";
import useEvent from "react-use-event-hook";
import { DndProvider } from "react-dnd";
import { TouchBackend } from "react-dnd-touch-backend";
import BackendAPI, {
  UserSettings,
  WasmAPI,
  listenMenuOpenAudioTracks,
  listenMenuRemoveSelectedTracks,
  listenOpenFiles,
} from "./api";
import { useHotkeys } from "react-hotkeys-hook";
import Control from "@thesia/viewer/prototypes/Control/Control";
import MainViewer from "@thesia/viewer/prototypes/MainViewer/MainViewer";
import { desktopBindings } from "./api/viewer-bindings";
import { isApple } from "./utils/osSpecifics";
import NavigationBar from "@thesia/viewer/prototypes/NavigationBar/NavigationBar";
import { BackendConstantsContext } from "./contexts";
import { SUPPORTED_TYPES } from "@thesia/viewer/prototypes/constants/tracks";
import useTracks from "./hooks/useTracks";
import useSelectedTracks from "@thesia/viewer/hooks/useSelectedTracks";
import { DevicePixelRatioProvider } from "./context-providers";
import usePlayer from "./hooks/usePlayer";
import "@thesia/viewer/styles/App.scss";
import { useGlobalEvents } from "./hooks/useGlobalEvents";
import { showFileOpenErrorMsg, getOpenFilesDialogHandler } from "./lib/open-files-dialog";
import { useOverlayScrollbars } from "@thesia/viewer/hooks/useOverlayScrollbars";

type AppProps = { userSettings: UserSettings };

export default function App({ userSettings }: AppProps) {
  const {
    trackIds,
    hiddenTrackIds,
    erroredTrackIds,
    trackIdChMap,
    isLoading,
    tracks,
    bounds,
    revision,
    analysisRevision,
    maxTrackSec,
    maxTrackHz,
    specSetting,
    blend: effectiveBlend,
    settingsError,
    controlRevision,
    dBRange,
    commonNormalize,
    commonGuardClipping,
    reloadTracks,
    addTracks,
    removeTracks,
    hideTracks,
    changeTrackOrder,
    showHiddenTracks,
    ignoreError,
    setSpecSetting,
    setBlend: saveBlend,
    setdBRange,
    setCommonNormalize,
    setCommonGuardClipping,
  } = useTracks(userSettings);
  const { blend, setBlend, flushBlend } = useBlend(effectiveBlend, saveBlend);

  const {
    selectedTrackIds,
    selectionIsAdded,
    selectTrack,
    selectAllTracks,
    selectTrackAfterAddTracks,
    selectTrackAfterRemoveTracks,
  } = useSelectedTracks(isApple());

  useGlobalEvents();

  const { PLAY_JUMP_SEC } = useContext(BackendConstantsContext);
  const player = usePlayer(
    selectedTrackIds.length > 0 &&
      !erroredTrackIds.includes(selectedTrackIds[selectedTrackIds.length - 1])
      ? selectedTrackIds[selectedTrackIds.length - 1]
      : -1,
    maxTrackSec,
  );

  const prevTrackIds = useRef<number[]>([]); // includes hidden tracks

  const importBatch = useEvent(
    async (paths: string[], drop?: { index: number; unsupportedPaths: string[] }) => {
      const invalidPaths = drop ? await addTracks(paths, drop.index) : await addTracks(paths);
      const unsupportedPaths = drop?.unsupportedPaths ?? [];
      if (unsupportedPaths.length || invalidPaths.length) {
        showFileOpenErrorMsg(unsupportedPaths, invalidPaths);
      }
    },
  );

  const openAudioTracks = useEvent((paths: string[]) => importBatch(paths));

  const addDroppedFile = useEvent(async (paths: string[], index: number) => {
    if (paths.length === 0) {
      console.error("no file dropped");
      return;
    }

    const newPaths: string[] = [];
    const unsupportedPaths: string[] = [];

    paths.forEach((path) => {
      const extension = path.split(".").pop();
      if (extension && SUPPORTED_TYPES.includes(extension)) newPaths.push(path);
      else unsupportedPaths.push(path);
    });

    return importBatch(newPaths, { index, unsupportedPaths });
  });

  useEffect(() => {
    const { openedFiles } = window;
    if (openedFiles) {
      openAudioTracks(openedFiles);
    }
    delete window.openedFiles;
    return cleanupListener(listenOpenFiles(openAudioTracks));
  }, [openAudioTracks]);

  const openAudioTracksHandler = useMemo(
    () => getOpenFilesDialogHandler(openAudioTracks),
    [openAudioTracks],
  );

  useEffect(() => {
    return cleanupListener(listenMenuOpenAudioTracks(openAudioTracksHandler));
  }, [openAudioTracksHandler]);

  const removeSelectedTracks = useEvent(async () => {
    if (selectedTrackIds.length === 0) return;
    await removeTracks(selectedTrackIds);
  });

  useHotkeys("backspace, delete", removeSelectedTracks, { preventDefault: true }, [
    removeSelectedTracks,
  ]);
  useEffect(() => {
    return cleanupListener(listenMenuRemoveSelectedTracks(removeSelectedTracks));
  }, [removeSelectedTracks]);

  useEffect(() => {
    const prevTrackIdsCount = prevTrackIds.current.length;
    const currTrackIdsCount = trackIds.length + hiddenTrackIds.length;

    if (prevTrackIdsCount === currTrackIdsCount) return;

    BackendAPI.changeMenuDepsOnTrackExistence(currTrackIdsCount > 0);

    if (prevTrackIdsCount < currTrackIdsCount) {
      selectTrackAfterAddTracks(prevTrackIds.current, trackIds);
    } else {
      selectTrackAfterRemoveTracks(prevTrackIds.current, trackIds);
    }

    prevTrackIds.current = trackIds.concat(hiddenTrackIds);
  }, [trackIds, hiddenTrackIds, selectTrackAfterAddTracks, selectTrackAfterRemoveTracks]);

  const getBounds = useMemo(() => async () => bounds ?? null, [bounds]);
  const fetchData = useMemo(
    () => async (trackId: number) => {
      const track = tracks.get(trackId)!;
      const summary = await track.getSummary();
      const mode = { Clip: "clipped", ReduceGlobalLevel: "globally reduced", Limiter: "reduced" }[
        commonGuardClipping
      ];
      return {
        fileName: track.displayName,
        time: new Date(track.durationSec * 1000).toISOString().substring(11, 23),
        formatName: summary?.format ?? "",
        bitDepth: summary?.bitDepth ?? "",
        bitrate: summary?.bitrate ?? "",
        sampleRate: track.sampleRate / 1000 + " kHz",
        globalLUFS: WasmAPI.formatNumberLabel(summary?.globalLUFS ?? -Infinity, 2) + " LUFS",
        guardClipStats:
          summary?.guardClipStats.map(([ch, text]): [number, string] => [
            ch,
            mode + " by " + text,
          ]) ?? [],
      };
    },
    [tracks, commonGuardClipping],
  );
  useOverlayScrollbars();

  return (
    <div id="App" className="App">
      <DndProvider backend={TouchBackend} options={{ enableMouseEvents: true }}>
        <NavigationBar
          player={player}
          isTrackEmpty={trackIds.length === 0}
          jumpSec={PLAY_JUMP_SEC}
          onVolumeChange={BackendAPI.setVolumedB}
        />
        <div className="flex-container-row flex-item-auto">
          {settingsError && <div role="alert">{settingsError}</div>}
          <Control
            key={controlRevision}
            flushBlend={flushBlend}
            specSetting={specSetting}
            setSpecSetting={setSpecSetting}
            blend={blend}
            setBlend={setBlend}
            dBRange={dBRange}
            setdBRange={setdBRange}
            commonGuardClipping={commonGuardClipping}
            setCommonGuardClipping={setCommonGuardClipping}
            commonNormalize={commonNormalize}
            setCommonNormalize={setCommonNormalize}
            isLoading={isLoading}
          />
          <DevicePixelRatioProvider>
            <MainViewer
              {...desktopBindings}
              freqScale={specSetting.freqScale}
              trackIds={trackIds}
              erroredTrackIds={erroredTrackIds}
              selectedTrackIds={selectedTrackIds}
              selectionIsAdded={selectionIsAdded}
              trackIdChMap={trackIdChMap}
              isLoading={isLoading}
              revision={revision}
              tracks={tracks}
              analysisRevision={analysisRevision}
              fetchData={fetchData}
              getAnalysisBounds={getBounds}
              maxTrackSec={maxTrackSec}
              maxTrackHz={maxTrackHz}
              blend={blend}
              commonNormalize={commonNormalize}
              commonGuardClipping={commonGuardClipping}
              player={player}
              openAudioTracksHandler={openAudioTracksHandler}
              addDroppedFile={addDroppedFile}
              ignoreError={ignoreError}
              reloadTracks={reloadTracks}
              removeTracks={removeTracks}
              hideTracks={hideTracks}
              changeTrackOrder={changeTrackOrder}
              showHiddenTracks={showHiddenTracks}
              selectTrack={selectTrack}
              selectAllTracks={selectAllTracks}
            />
          </DevicePixelRatioProvider>
        </div>
      </DndProvider>
    </div>
  );
}
