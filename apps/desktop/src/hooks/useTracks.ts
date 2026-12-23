import { desktopViewerHost } from "src/api/viewer-host";
import { useMemo, useState } from "react";
import { difference } from "@thesia/viewer/utils/arrayUtils";
import { summaryReader } from "@thesia/viewer/api/summary";
import type { TrackInfo } from "@thesia/viewer/api/host";
import useEvent from "react-use-event-hook";
import type { DesktopChange, UserSettings } from "src/api/backend-wrapper";
import BackendAPI from "../api";

type LocalTrack = TrackInfo & { displayName: string; getSummary: ReturnType<typeof summaryReader> };
function localTrack(info: TrackInfo, displayName: string): LocalTrack {
  return {
    ...info,
    displayName,
    getSummary: summaryReader(info.trackId, BackendAPI.getTrackSummary),
  };
}

function useTracks(userSettings: UserSettings) {
  const [tracks, setTracks] = useState(new Map<number, LocalTrack>());
  const [trackIds, setTrackIds] = useState<number[]>([]);
  const [hiddenTrackIds, setHiddenTrackIds] = useState<number[]>([]);
  const [erroredTrackIds, setErroredTrackIds] = useState<number[]>([]);
  const [pending, setPending] = useState(0);
  const [analysisRevision, setAnalysisRevision] = useState(0);
  const [revision, setRevision] = useState(0);
  const [bounds, setBounds] = useState<DesktopChange["analysisBounds"]>();
  const dimensions = useMemo(() => {
    const trackIdChMap: IdChMap = new Map();
    let maxTrackSec = 0,
      maxTrackHz = 0;
    for (const { trackId, channels, durationSec, sampleRate } of tracks.values()) {
      maxTrackSec = Math.max(maxTrackSec, durationSec);
      maxTrackHz = Math.max(maxTrackHz, sampleRate / 2);
      trackIdChMap.set(
        trackId,
        Array.from({ length: channels }, (_, channel) => ({ trackId, channel })),
      );
    }
    return { maxTrackSec, maxTrackHz, trackIdChMap };
  }, [tracks]);
  const [currentSpecSetting, setCurrentSpecSetting] = useState<SpecSetting>(
    userSettings.specSetting,
  );
  const [blend, setBlend] = useState<number>(userSettings.blend);
  const [currentdBRange, setCurrentdBRange] = useState<number>(userSettings.dBRange);
  const [currentCommonGuardClipping, setCurrentCommonGuardClipping] = useState<GuardClippingMode>(
    userSettings.commonGuardClipping,
  );
  const [currentCommonNormalize, setCurrentCommonNormalize] = useState<NormalizeTarget>(
    userSettings.commonNormalize,
  );

  const mutate = useEvent(async (work: () => Promise<DesktopChange>, index?: number) => {
    setPending((n) => n + 1);
    try {
      const change = await work();
      const { added, removedIds, updated, displayNames, failedIds, unchangedIds, changedIds } =
        change;
      setErroredTrackIds((previous) =>
        difference(previous, [...removedIds, ...failedIds, ...unchangedIds, ...changedIds]).concat(
          failedIds,
        ),
      );
      if (added.length || removedIds.length || updated.length) {
        setTracks((previous) => {
          const next = new Map(previous);
          removedIds.forEach((id) => next.delete(id));
          for (const info of [...added, ...updated]) {
            const id = info.trackId;
            next.set(id, localTrack(info, displayNames[id] ?? previous.get(id)?.displayName ?? ""));
          }
          for (const [id, track] of next)
            if (displayNames[id] && displayNames[id] !== track.displayName)
              next.set(id, { ...track, displayName: displayNames[id] });
          return next;
        });
        setTrackIds((previous) => {
          const next = difference(previous, removedIds);
          next.splice(index ?? next.length, 0, ...added.map((t) => t.trackId));
          return next;
        });
        setHiddenTrackIds((previous) => difference(previous, removedIds));
        setBounds(change.analysisBounds);
        if (change.analysisChanged) setAnalysisRevision((v) => v + 1);
        setRevision((v) => v + 1);
      }
      return change.invalidPaths;
    } catch (error) {
      console.error(error);
      alert("Could not update tracks");
      return [];
    } finally {
      setPending((n) => n - 1);
    }
  });
  const addTracks = useEvent((paths: string[], index?: number) =>
    mutate(() => desktopViewerHost.addTracks(paths.map((path) => ({ path }))), index),
  );
  const reloadTracks = useEvent(async (ids: number[]) => {
    await mutate(() => BackendAPI.reloadTracks(ids));
  });
  const removeTracks = useEvent(async (ids: number[]) => {
    await mutate(() => desktopViewerHost.removeTracks(ids));
  });
  const ignoreError = useEvent((id: number) =>
    setErroredTrackIds((previous) => difference(previous, [id])),
  );

  const hideTracks = useEvent((dragId: number, ids: number[]) => {
    const newTrackIds = trackIds.filter((id) => !ids.includes(id));
    const dragIndex = newTrackIds.indexOf(dragId);
    setTimeout(() => {
      setTrackIds(newTrackIds);
      setHiddenTrackIds(ids);
    });
    return dragIndex;
  });

  const changeTrackOrder = useEvent((dragIndex: number, hoverIndex: number) =>
    setTrackIds((previous) => {
      const next = [...previous];
      next.splice(dragIndex, 1);
      next.splice(hoverIndex, 0, previous[dragIndex]);
      return next;
    }),
  );

  const showHiddenTracks = useEvent((hoverIndex: number) => {
    setTrackIds((previous) => {
      const next = [...previous];
      next.splice(hoverIndex + 1, 0, ...hiddenTrackIds);
      return next;
    });
    setHiddenTrackIds([]);
  });

  async function updateAnalysis<K extends Exclude<keyof UserSettings, "blend">>(
    key: K,
    update: () => Promise<void>,
    read: () => Promise<UserSettings[K]>,
    apply: (value: UserSettings[K]) => void,
  ) {
    setPending((n) => n + 1);
    await update();
    const effective = await read();
    apply(effective);
    await BackendAPI.setUserSettings({ [key]: effective });
    if (key === "commonNormalize" || key === "commonGuardClipping")
      setTracks(
        (prev) =>
          new Map(
            [...prev].map(([id, track]) => [
              id,
              localTrack({ ...track, audioRevision: track.audioRevision + 1 }, track.displayName),
            ]),
          ),
      );
    setAnalysisRevision((v) => v + 1);
    setBounds(undefined);
    setRevision((v) => v + 1);
    setPending((n) => n - 1);
  }

  const setBlendAndSetUserSetting = useEvent((v: number) => {
    setBlend(v);
    BackendAPI.setUserSettings({ blend: v });
  });

  const setSpecSetting = useEvent((value: SpecSetting) =>
    updateAnalysis(
      "specSetting",
      () => desktopViewerHost.updateUserSettings({ specSetting: value }),
      BackendAPI.getSpecSetting,
      setCurrentSpecSetting,
    ),
  );

  const setdBRange = useEvent((value: number) =>
    updateAnalysis(
      "dBRange",
      () => desktopViewerHost.updateUserSettings({ dBRange: value }),
      BackendAPI.getdBRange,
      setCurrentdBRange,
    ),
  );

  const setCommonGuardClipping = useEvent((value: GuardClippingMode) =>
    updateAnalysis(
      "commonGuardClipping",
      () => BackendAPI.setCommonGuardClipping(value),
      BackendAPI.getCommonGuardClipping,
      setCurrentCommonGuardClipping,
    ),
  );

  const setCommonNormalize = useEvent((value: NormalizeTarget) =>
    updateAnalysis(
      "commonNormalize",
      () => BackendAPI.setCommonNormalize(value),
      BackendAPI.getCommonNormalize,
      setCurrentCommonNormalize,
    ),
  );

  return {
    trackIds,
    hiddenTrackIds,
    erroredTrackIds,
    ...dimensions,
    isLoading: pending > 0,
    tracks,
    bounds,
    revision,
    analysisRevision,
    specSetting: currentSpecSetting,
    blend,
    dBRange: currentdBRange,
    commonNormalize: currentCommonNormalize,
    commonGuardClipping: currentCommonGuardClipping,
    reloadTracks,

    addTracks,
    removeTracks,
    hideTracks,
    changeTrackOrder,
    showHiddenTracks,
    ignoreError,
    setSpecSetting,
    setBlend: setBlendAndSetUserSetting,
    setdBRange,
    setCommonNormalize,
    setCommonGuardClipping,
  };
}

export default useTracks;
