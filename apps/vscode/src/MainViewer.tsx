import { formatTrackSummary } from "@thesia/viewer/api/summary";
import { trackLayout, decodeBounds } from "@thesia/viewer/api/host";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import useEvent from "react-use-event-hook";
import { DndProvider } from "react-dnd";
import { TouchBackend } from "react-dnd-touch-backend";
import { useDevicePixelRatio } from "use-device-pixel-ratio";
import type { TimelinePosition } from "@thesia/viewer/api/host";
import WasmAPI from "@thesia/viewer/api/wasm-wrapper";
import { DevicePixelRatioContext } from "@thesia/viewer/contexts";
import { useBlend } from "@thesia/viewer/hooks/useBlend";
import useSelectedTracks from "@thesia/viewer/hooks/useSelectedTracks";
import { useOverlayScrollbars } from "@thesia/viewer/hooks/useOverlayScrollbars";
import usePlaybackHotkeys from "@thesia/viewer/hooks/usePlaybackHotkeys";
import Viewer, { type ViewerActions } from "@thesia/viewer/prototypes/MainViewer/MainViewer";
import ViewerLayout from "@thesia/viewer/prototypes/ViewerLayout/ViewerLayout";
import type { ViewerAction } from "@thesia/vscode-protocol";
import usePlayer from "./usePlayer";
import type { ReadPlaybackChunk } from "./playback";
import type { ViewerSnapshot } from "./viewerTracks";

export type DropTarget = {
  dragOver: ViewerActions["dragOver"];
  dragLeave: ViewerActions["dragLeave"];
  insert: (ids: number[], trackIdx: number) => void;
};

type Props = {
  snapshot: ViewerSnapshot;
  onToggleControls: () => void;
  saveBlend: (value: number) => Promise<void>;
  initialPosition: TimelinePosition;
  selectionRequest?: { selectTrack: number };
  onPosition: (patch: Partial<TimelinePosition>) => void;
  dropTargetRef: RefObject<DropTarget | null>;
  onOpenFiles: () => void;
  onRemove: (ids: number[]) => void;
  onIgnoreReloadError: (trackId: number) => void;
  onReload: (ids: number[]) => void;

  readPlaybackChunk: ReadPlaybackChunk;
  onPlaybackError: (error: unknown) => void;
  onFirstRender: () => void;
  children: React.ReactNode;
};

const isApple = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const jumpSec = 1;
const bigJumpSec = 5;

export default function MainViewer({
  snapshot: { tracks, userSettings, busy, analysisBounds, analysisRevision, reloadErrors },
  initialPosition,
  onToggleControls,
  saveBlend,
  selectionRequest,
  onPosition,
  dropTargetRef,
  onOpenFiles,
  onRemove,
  onReload,
  onIgnoreReloadError,
  readPlaybackChunk,
  onPlaybackError,
  onFirstRender,
  children,
}: Props) {
  const blendControl = useBlend(userSettings.blend, saveBlend);
  useOverlayScrollbars();
  const dpr = useDevicePixelRatio({ round: false });
  const { channelsByTrack, maxTrackSec, maxTrackHz } = useMemo(() => trackLayout(tracks), [tracks]);
  const [order, setOrder] = useState(initialPosition.trackOrder ?? []);
  const orderedIds = useMemo(() => {
    const remaining = new Set(channelsByTrack.keys());
    return [...order.filter((trackId) => remaining.delete(trackId)), ...remaining];
  }, [order, channelsByTrack]);
  const [hidden, setHidden] = useState<number[]>([]);
  const dragGroup = useRef<number[]>([]);
  const trackIds = useMemo(
    () => orderedIds.filter((trackId) => !hidden.includes(trackId)),
    [orderedIds, hidden],
  );
  const {
    selectedTrackIds,
    pivotId,
    selectionIsAdded,
    selectTrack,
    selectAllTracks,
    selectTrackAfterAddTracks,
    selectTrackAfterRemoveTracks,
  } = useSelectedTracks(isApple, initialPosition);

  const appliedSelection = useRef<Props["selectionRequest"]>(undefined);
  const previousIds = useRef(initialPosition.trackOrder ?? initialPosition.selectedTrackIds ?? []);
  useEffect(() => {
    if (busy) return;
    const previous = previousIds.current;
    previousIds.current = orderedIds;
    if (
      selectionRequest &&
      selectionRequest !== appliedSelection.current &&
      orderedIds.includes(selectionRequest.selectTrack)
    ) {
      appliedSelection.current = selectionRequest;
      selectTrack(null, selectionRequest.selectTrack, orderedIds);
    } else if (orderedIds.some((trackId) => !previous.includes(trackId)))
      selectTrackAfterAddTracks(previous, orderedIds);
    else if (
      previous.some((trackId) => !orderedIds.includes(trackId)) ||
      (!selectedTrackIds.length && orderedIds.length)
    )
      selectTrackAfterRemoveTracks(previous, orderedIds);
    onPosition({ trackOrder: orderedIds });
  }, [
    busy,
    orderedIds,
    onPosition,
    selectTrackAfterAddTracks,
    selectTrackAfterRemoveTracks,
    selectionRequest,
    selectTrack,
    selectedTrackIds.length,
  ]);
  useEffect(() => {
    onPosition({ selectedTrackIds, selectionAnchorId: pivotId });
  }, [onPosition, selectedTrackIds, pivotId]);

  const insert = useEvent((ids: number[], trackIdx: number) => {
    const reordered = orderedIds.filter((trackId) => !ids.includes(trackId));
    reordered.splice(trackIdx, 0, ...ids);
    setOrder(reordered);
  });
  const hideTracks = useEvent((dragId: number, ids: number[]) => {
    // Selection order can differ from the displayed order, including the grabbed row.
    const selected = new Set([dragId, ...ids]);
    dragGroup.current = orderedIds.filter((trackId) => selected.has(trackId));
    setHidden(ids);
    return orderedIds.filter((trackId) => !ids.includes(trackId)).indexOf(dragId);
  });
  const changeTrackOrder = useEvent((from: number, to: number) => {
    const next = trackIds.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    setOrder([...next, ...hidden]);
  });
  const showHiddenTracks = useEvent((trackIdx: number) => {
    if (dragGroup.current.length > 1) insert(dragGroup.current, trackIdx);
    dragGroup.current = [];
    setHidden([]);
  });
  const moveSelection = useEvent((offset: number) => {
    const next = orderedIds.slice();
    const indices = next.flatMap((trackId, trackIdx) =>
      selectedTrackIds.includes(trackId) ? [trackIdx] : [],
    );
    if (offset > 0) indices.reverse();
    for (const trackIdx of indices) {
      const targetIdx = trackIdx + offset;
      if (targetIdx >= 0 && targetIdx < next.length && !selectedTrackIds.includes(next[targetIdx]))
        [next[trackIdx], next[targetIdx]] = [next[targetIdx], next[trackIdx]];
    }
    setOrder(next);
  });

  const [cursorSec, setCursorSec] = useState(initialPosition.cursorSec ?? 0);
  const selectSecRef = useRef(cursorSec);
  // Keep the saved cursor through offline retries, but reset it when the list is cleared.
  const allTracksOffline = tracks.length > 0 && maxTrackSec === 0;
  const setSelectSec = useEvent((sec: number) => {
    if (allTracksOffline || !Number.isFinite(sec)) return;
    const next = Math.max(0, Math.min(maxTrackSec, sec));
    selectSecRef.current = next;
    setCursorSec(next);
    onPosition({ cursorSec: next });
  });
  useEffect(() => {
    if (busy || allTracksOffline) return;
    if (cursorSec > maxTrackSec) setSelectSec(maxTrackSec);
  }, [allTracksOffline, busy, cursorSec, maxTrackSec, setSelectSec]);
  const tracksById = useMemo(
    () => new Map(tracks.map((track) => [track.trackId, track])),
    [tracks],
  );
  const selectedId = selectedTrackIds.at(-1);
  const playbackTrack =
    selectedId !== undefined && !(selectedId in reloadErrors)
      ? tracksById.get(selectedId)?.playback
      : undefined;
  const player = usePlayer(
    playbackTrack,
    selectSecRef,
    setSelectSec,
    readPlaybackChunk,
    onPlaybackError,
    initialPosition.volume_dB ?? 0,
    onPosition,
  );
  const { togglePlay, jump, rewindToFront } = player;
  usePlaybackHotkeys(togglePlay, rewindToFront);
  useHotkeys(
    "comma,period,shift+comma,shift+period",
    (e) => {
      jump((e.code === "Comma" ? -1 : 1) * (e.shiftKey ? bigJumpSec : jumpSec));
    },
    { preventDefault: true },
  );

  const modifySelection = useEvent((action: "removeSelected" | "reloadSelected") => {
    if (busy || !selectedTrackIds.length) return;
    if (action === "removeSelected") onRemove(selectedTrackIds);
    else onReload(selectedTrackIds);
  });
  useHotkeys("delete,backspace", () => modifySelection("removeSelected"), { preventDefault: true });
  const subscribe = useCallback(
    (actions: ViewerActions) => {
      dropTargetRef.current = { ...actions, insert };
      let contextTarget: Element | null = null;
      const rememberTarget = (event: MouseEvent) => {
        contextTarget =
          event.target instanceof Element ? event.target.closest("[data-vscode-context]") : null;
      };
      const listener = (event: Event) => {
        const action = (event as CustomEvent<ViewerAction>).detail;
        switch (action) {
          case "togglePlay":
            togglePlay();
            break;
          case "rewind":
            jump(-jumpSec);
            break;
          case "fastForward":
            jump(jumpSec);
            break;
          case "rewindBig":
            jump(-bigJumpSec);
            break;
          case "fastForwardBig":
            jump(bigJumpSec);
            break;
          case "rewindToFront":
            rewindToFront();
            break;
          case "removeSelected":
          case "reloadSelected":
            modifySelection(action);
            break;
          case "editAmpRange":
          case "editUpperHz":
          case "editLowerHz":
            contextTarget
              ?.querySelector<HTMLButtonElement>(`[data-axis-action="${action}"]`)
              ?.click();
            break;
          case "moveUp":
            moveSelection(-1);
            break;
          case "moveDown":
            moveSelection(1);
            break;
          default:
            actions[action]();
        }
      };
      window.addEventListener("contextmenu", rememberTarget, true);
      window.addEventListener("thesia:action", listener);
      return () => {
        dropTargetRef.current = null;
        window.removeEventListener("contextmenu", rememberTarget, true);
        window.removeEventListener("thesia:action", listener);
      };
    },
    [dropTargetRef, insert, modifySelection, moveSelection, togglePlay, jump, rewindToFront],
  );

  const bounds = useMemo(() => analysisBounds && decodeBounds(analysisBounds), [analysisBounds]);
  const fetchData = useCallback(
    (trackId: number) => {
      const track = tracksById.get(trackId)!;
      return formatTrackSummary(track, track.displayName ?? track.name, WasmAPI.formatNumberLabel);
    },
    [tracksById],
  );

  return (
    <DndProvider backend={TouchBackend} options={{ enableMouseEvents: true }}>
      <ViewerLayout
        blendControl={blendControl}
        controlsVisible={userSettings.controlsVisible}
        onToggleControls={onToggleControls}
        player={player}
        jumpSec={jumpSec}
        canPlay={!!playbackTrack}
        initialVolume_dB={initialPosition.volume_dB}
        onVolumeChange={player.setVolume_dB}
        cursorSec={cursorSec}
        isTrackEmpty={!tracks.length}
        controls={children}
      >
        <DevicePixelRatioContext.Provider value={dpr}>
          <Viewer
            isApple={isApple}
            fetchData={fetchData}
            analysisBounds={bounds}
            subscribe={subscribe}
            initialPosition={initialPosition}
            onPosition={onPosition}
            onFirstRender={onFirstRender}
            tracks={tracksById}
            analysisRevision={analysisRevision}
            trackIds={trackIds}
            channelsByTrack={channelsByTrack}
            isLoading={busy}
            maxTrackSec={maxTrackSec}
            maxTrackHz={maxTrackHz || 1}
            selectedTrackIds={selectedTrackIds}
            selectionIsAdded={selectionIsAdded}
            selectTrack={selectTrack}
            selectAllTracks={selectAllTracks}
            hideTracks={hideTracks}
            changeTrackOrder={changeTrackOrder}
            showHiddenTracks={showHiddenTracks}
            player={player}
            cursorSec={cursorSec}
            freqScale={userSettings.specSetting.freqScale}
            blend={blendControl.blend}
            commonNormalize={userSettings.commonNormalize}
            commonGuardClipping={userSettings.commonGuardClipping}
            openAudioTracksHandler={onOpenFiles}
            reloadTracks={onReload}
            removeTracks={onRemove}
            ignoreError={onIgnoreReloadError}
            erroredTrackIds={Object.keys(reloadErrors).map(Number)}
            reloadErrors={reloadErrors}
          />
        </DevicePixelRatioContext.Provider>
      </ViewerLayout>
    </DndProvider>
  );
}
