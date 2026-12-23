import { desktopViewerHost } from "src/api/viewer-host";
import { useRef, useState, useEffect } from "react";
import { difference } from "@thesia/viewer/utils/arrayUtils";
import useEvent from "react-use-event-hook";
import { UserSettings } from "src/api/backend-wrapper";
import BackendAPI from "../api";

type AddTracksResultType = {
  existingIds: number[];
  invalidPaths: string[];
};

const getTrackIdChMap = async (trackIds: number[]) => {
  const idChArrTuples: [number, IdChArr][] = await Promise.all(
    trackIds.map(async (id) => {
      const idChArr = await getTrackIdChArr(id);
      return [id, idChArr];
    }),
  );
  return new Map(idChArrTuples);
};

const getTrackIdChArr = async (id: number) => {
  return Array.from({ length: await BackendAPI.getChannelCounts(id) }, (_, ch) => `${id}_${ch}`);
};

function useTracks(userSettings: UserSettings) {
  const [trackIds, setTrackIds] = useState<number[]>([]);
  const [hiddenTrackIds, setHiddenTrackIds] = useState<number[]>([]);
  const [erroredTrackIds, setErroredTrackIds] = useState<number[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [needRefreshTrackIdChArr, setNeedRefreshTrackIdChArr] = useState<IdChArr>([]);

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

  const waitingIdsRef = useRef<Set<number>>(new Set());
  const addToWaitingIds = useEvent((ids: number[]) => {
    ids.forEach((id) => waitingIdsRef.current.add(id));
  });

  const [maxTrackSec, setMaxTrackSec] = useState<number>(0);
  const [maxTrackHz, setMaxTrackHz] = useState<number>(0);
  const [trackIdChMap, setTrackIdChMap] = useState<IdChMap>(new Map());
  const prevTrackIdsKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const trackIdsKey = trackIds.join(",");
    const trackIdsChanged = prevTrackIdsKeyRef.current !== trackIdsKey;
    prevTrackIdsKeyRef.current = trackIdsKey;
    if (!trackIdsChanged && needRefreshTrackIdChArr.length === 0) return;

    Promise.all([
      BackendAPI.getLongestTrackLengthSec(),
      BackendAPI.getMaxTrackHz(),
      getTrackIdChMap(trackIds),
    ]).then(([_maxTrackSec, _maxTrackHz, _trackIdChMap]) => {
      setMaxTrackSec(_maxTrackSec);
      setMaxTrackHz(_maxTrackHz);
      setTrackIdChMap(_trackIdChMap);
    });
  }, [trackIds, needRefreshTrackIdChArr]);

  const addTracks = useEvent(
    async (paths: string[], index: number | null = null): Promise<AddTracksResultType> => {
      try {
        setIsLoading(true);
        const idsOfInputPaths = await Promise.all(paths.map(BackendAPI.findIdByPath));
        const newPaths = paths.filter((_, i) => idsOfInputPaths[i] === -1);
        const existingIds = idsOfInputPaths.filter((id) => id !== -1);

        if (!newPaths.length) return { existingIds, invalidPaths: [] };

        const newIds = [...Array(newPaths.length).keys()].map((i) => {
          if (waitingIdsRef.current.size > 0) {
            const id = waitingIdsRef.current.values().next().value as number;
            waitingIdsRef.current.delete(id);
            return id;
          }
          return trackIds.length + i;
        });

        const addedIds = await desktopViewerHost.addTracks(
          newPaths.map((path, i) => ({ id: newIds[i], path })),
        );
        if (addedIds.length) {
          setTrackIds((prevTrackIds) => {
            if (index === null) {
              return prevTrackIds.concat(addedIds);
            }
            const newTrackIds = [...prevTrackIds];
            newTrackIds.splice(index, 0, ...addedIds);
            return newTrackIds;
          });
        }

        if (newIds.length === addedIds.length) return { existingIds, invalidPaths: [] };

        const invalidIds = difference(newIds, addedIds);
        const invalidPaths = invalidIds.map((id) => newPaths[newIds.indexOf(id)]);
        addToWaitingIds(invalidIds);

        return { existingIds, invalidPaths };
      } catch (err) {
        console.error("Track adds error", err);
        alert("Track adds error");

        return { existingIds: [], invalidPaths: [] };
      }
    },
  );

  const reloadTracks = useEvent(async (ids: number[]) => {
    try {
      setIsLoading(true);
      const { changedIds, failedIds } = await BackendAPI.reloadTracks(ids);
      setErroredTrackIds((previous) => difference(previous, ids).concat(failedIds));
      if (changedIds.length > 0) {
        setTrackIds((prevTrackIds) => prevTrackIds.slice());
      }
    } catch (err) {
      console.error("Could not reload tracks", err);
    }
  });

  const refreshTracks = useEvent(async () => {
    try {
      const needRefreshIdChArr = await BackendAPI.applyTrackListChanges();
      if (needRefreshIdChArr)
        setNeedRefreshTrackIdChArr(
          needRefreshIdChArr.map(({ trackId, channel }) => trackId + "_" + channel),
        );

      setIsLoading(false);
    } catch (err) {
      console.error("Could not refresh tracks", err);
    }
  });

  const ignoreError = useEvent((erroredId: number) => {
    setErroredTrackIds((prevErroredTrackIds) => difference(prevErroredTrackIds, [erroredId]));
  });

  const removeTracks = useEvent(async (ids: number[]) => {
    const existingIds = ids.filter((id) => trackIds.includes(id));
    if (existingIds.length === 0) return;
    setIsLoading(true);
    setTrackIds((prevTrackIds) => difference(prevTrackIds, ids));
    setErroredTrackIds((prevErroredTrackIds) => difference(prevErroredTrackIds, ids));

    addToWaitingIds(ids);
    try {
      await desktopViewerHost.removeTracks(ids);
    } catch (err) {
      console.error("Could not remove track", err);
      alert("Could not remove track");
    }
  });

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
    setIsLoading(true);
    await update();
    const effective = await read();
    apply(effective);
    await BackendAPI.setUserSettings({ [key]: effective });
    setNeedRefreshTrackIdChArr(Array.from(trackIdChMap.values()).flat());
    setIsLoading(false);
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

  const finishRefreshTracks = useEvent(() => {
    setNeedRefreshTrackIdChArr([]);
  });

  return {
    trackIds,
    hiddenTrackIds,
    erroredTrackIds,
    trackIdChMap,
    isLoading,
    needRefreshTrackIdChArr,
    maxTrackSec,
    maxTrackHz,
    specSetting: currentSpecSetting,
    blend,
    dBRange: currentdBRange,
    commonNormalize: currentCommonNormalize,
    commonGuardClipping: currentCommonGuardClipping,
    reloadTracks,
    refreshTracks,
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
    finishRefreshTracks,
  };
}

export default useTracks;
