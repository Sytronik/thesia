import { settingsDiff } from "@thesia/viewer/api/settings";
import { desktopViewerHost } from "src/api/viewer-host";
import { useMemo, useState, useRef } from "react";
import { difference } from "@thesia/viewer/utils/arrayUtils";
import { summaryReader } from "@thesia/viewer/api/summary";
import { trackLayout, type TrackInfo, type UserSettingsPatch } from "@thesia/viewer/api/host";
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
  const [bounds, setBounds] = useState<DesktopChange["analysisBounds"]>();
  const dimensions = useMemo(() => trackLayout(tracks.values()), [tracks]);
  const [settings, setSettings] = useState(userSettings);
  const latest = useRef(userSettings);
  const [settingsError, setSettingsError] = useState("");
  const [controlRevision, resetControls] = useState(0);

  const mutate = useEvent(async (work: () => Promise<DesktopChange>, insertionIdx?: number) => {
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
          next.splice(insertionIdx ?? next.length, 0, ...added.map((t) => t.trackId));
          return next;
        });
        setHiddenTrackIds((previous) => difference(previous, removedIds));
        setBounds(change.analysisBounds);
        if (change.analysisChanged) setAnalysisRevision((v) => v + 1);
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
  const addTracks = useEvent((paths: string[], insertionIdx?: number) =>
    mutate(() => desktopViewerHost.addTracks(paths.map((path) => ({ path }))), insertionIdx),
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
    const dragIdx = newTrackIds.indexOf(dragId);
    setTimeout(() => {
      setTrackIds(newTrackIds);
      setHiddenTrackIds(ids);
    });
    return dragIdx;
  });

  const changeTrackOrder = useEvent((dragIdx: number, hoverIdx: number) =>
    setTrackIds((previous) => {
      const next = [...previous];
      next.splice(dragIdx, 1);
      next.splice(hoverIdx, 0, previous[dragIdx]);
      return next;
    }),
  );

  const showHiddenTracks = useEvent((hoverIdx: number) => {
    setTrackIds((previous) => {
      const next = [...previous];
      next.splice(hoverIdx + 1, 0, ...hiddenTrackIds);
      return next;
    });
    setHiddenTrackIds([]);
  });

  const update = useEvent(async (patch: UserSettingsPatch) => {
    const loading = patch.blend === undefined && patch.controlsVisible === undefined;
    if (loading) setPending((n) => n + 1);
    try {
      const { analysisBounds, ...effective } = await desktopViewerHost.updateUserSettings(patch);
      const { blend, controlsVisible, ...analysis } = settingsDiff(latest.current, effective);
      if (controlsVisible !== undefined || blend !== undefined || Object.keys(analysis).length) {
        latest.current = effective;
        setSettings(effective);
      }
      if (analysis.commonNormalize || analysis.commonGuardClipping) {
        setTracks(
          (prev) =>
            new Map(
              [...prev].map(([id, track]) => [
                id,
                localTrack({ ...track, audioRevision: track.audioRevision + 1 }, track.displayName),
              ]),
            ),
        );
      }
      if (Object.keys(analysis).length) {
        setAnalysisRevision((v) => v + 1);
        setBounds(analysisBounds);
      }
      setSettingsError("");
    } catch (error) {
      setSettingsError(String(error));
      resetControls((n) => n + 1);
    } finally {
      if (loading) setPending((n) => n - 1);
    }
  });
  return {
    trackIds,
    hiddenTrackIds,
    erroredTrackIds,
    ...dimensions,
    isLoading: pending > 0,
    tracks,
    bounds,
    analysisRevision,
    ...settings,
    settingsError,
    controlRevision,
    reloadTracks,
    addTracks,
    removeTracks,
    hideTracks,
    changeTrackOrder,
    showHiddenTracks,
    ignoreError,
    setSpecSetting: useEvent((specSetting: Partial<SpecSetting>) => update({ specSetting })),
    setControlsVisible: useEvent((controlsVisible: boolean) => update({ controlsVisible })),
    setBlend: useEvent((blend: number) => update({ blend })),
    setdBRange: useEvent((dBRange: number) => update({ dBRange })),
    setCommonNormalize: useEvent((commonNormalize: NormalizeTarget) => update({ commonNormalize })),
    setCommonGuardClipping: useEvent((commonGuardClipping: GuardClippingMode) =>
      update({ commonGuardClipping }),
    ),
  };
}

export default useTracks;
