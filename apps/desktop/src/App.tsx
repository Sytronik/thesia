import { formatTrackSummary } from "@thesia/viewer/api/summary";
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
import ViewerLayout from "@thesia/viewer/prototypes/ViewerLayout/ViewerLayout";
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
    channelsByTrack,
    isLoading,
    tracks,
    bounds,
    analysisRevision,
    maxTrackSec,
    maxTrackHz,
    specSetting,
    blend: effectiveBlend,
    controlsVisible,
    setControlsVisible,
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
    async (paths: string[], drop?: { dropIdx: number; unsupportedPaths: string[] }) => {
      const invalidPaths = drop ? await addTracks(paths, drop.dropIdx) : await addTracks(paths);
      const unsupportedPaths = drop?.unsupportedPaths ?? [];
      if (unsupportedPaths.length || invalidPaths.length) {
        showFileOpenErrorMsg(unsupportedPaths, invalidPaths);
      }
    },
  );

  const openAudioTracks = useEvent((paths: string[]) => importBatch(paths));

  const addDroppedFile = useEvent(async (paths: string[], dropIdx: number) => {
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

    return importBatch(newPaths, { dropIdx, unsupportedPaths });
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
    const prevNumTrackIds = prevTrackIds.current.length;
    const currNumTrackIds = trackIds.length + hiddenTrackIds.length;

    if (prevNumTrackIds === currNumTrackIds) return;

    BackendAPI.changeMenuDepsOnTrackExistence(currNumTrackIds > 0);

    if (prevNumTrackIds < currNumTrackIds) {
      selectTrackAfterAddTracks(prevTrackIds.current, trackIds);
    } else {
      selectTrackAfterRemoveTracks(prevTrackIds.current, trackIds);
    }

    prevTrackIds.current = trackIds.concat(hiddenTrackIds);
  }, [trackIds, hiddenTrackIds, selectTrackAfterAddTracks, selectTrackAfterRemoveTracks]);

  const fetchData = useMemo(
    () => (trackId: number) => {
      const track = tracks.get(trackId)!;
      return formatTrackSummary(
        track,
        track.displayName,
        WasmAPI.formatNumberLabel,
        commonGuardClipping,
      );
    },
    [tracks, commonGuardClipping],
  );
  useOverlayScrollbars();

  return (
    <div id="App" className="App">
      <DndProvider backend={TouchBackend} options={{ enableMouseEvents: true }}>
        <ViewerLayout
          controlsVisible={controlsVisible}
          onToggleControls={() => setControlsVisible(!controlsVisible)}
          player={player}
          isTrackEmpty={trackIds.length === 0}
          jumpSec={PLAY_JUMP_SEC}
          onVolumeChange={BackendAPI.setVolumedB}
          controls={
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
          }
        >
          {settingsError && <div role="alert">{settingsError}</div>}
          <DevicePixelRatioProvider>
            <MainViewer
              {...desktopBindings}
              freqScale={specSetting.freqScale}
              trackIds={trackIds}
              erroredTrackIds={erroredTrackIds}
              selectedTrackIds={selectedTrackIds}
              selectionIsAdded={selectionIsAdded}
              channelsByTrack={channelsByTrack}
              isLoading={isLoading}
              tracks={tracks}
              analysisRevision={analysisRevision}
              fetchData={fetchData}
              analysisBounds={bounds}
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
        </ViewerLayout>
      </DndProvider>
    </div>
  );
}
