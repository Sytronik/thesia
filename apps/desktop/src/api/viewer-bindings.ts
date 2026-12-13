import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ViewerBindings } from "@thesia/viewer/prototypes/MainViewer/MainViewer";
import { isApple } from "../utils/osSpecifics";
import BackendAPI, {
  WasmAPI,
  listenFreqZoomIn,
  listenFreqZoomOut,
  listenMenuResetAxisRange,
  listenMenuSelectAllTracks,
  listenTimeZoomIn,
  listenTimeZoomOut,
  listenMenuEditAmpRange,
  listenMenuEditFreqLowerLimit,
  listenMenuEditFreqUpperLimit,
} from "./index";

const fetchData = async (trackId: number) => {
  const formatInfo = await BackendAPI.getFormatInfo(trackId);
  const globalLUFS = WasmAPI.formatNumberLabel(await BackendAPI.getGlobalLUFS(trackId), 2);
  return {
    fileName: await BackendAPI.getFileName(trackId),
    time: new Date((await BackendAPI.getLengthSec(trackId)) * 1000).toISOString().substring(11, 23),
    formatName: formatInfo.name,
    bitDepth: formatInfo.bitDepth,
    bitrate: formatInfo.bitrate,
    sampleRate: `${formatInfo.sampleRate / 1000} kHz`,
    globalLUFS: `${globalLUFS} LUFS`,
    guardClipStats: await BackendAPI.getGuardClipStats(trackId),
  };
};

export const desktopBindings: ViewerBindings = {
  isApple: isApple(),
  fetchData,
  showTrackContextMenu: BackendAPI.showTrackContextMenu,
  listenEdit: listenMenuEditAmpRange,
  listenEditLower: listenMenuEditFreqLowerLimit,
  listenEditUpper: listenMenuEditFreqUpperLimit,
  async getAnalysisBounds() {
    const [mindB, maxdB] = await Promise.all([BackendAPI.getMindB(), BackendAPI.getMaxdB()]);
    return { mindB, maxdB };
  },
  subscribe(actions) {
    const subscriptions = [
      listenFreqZoomIn(actions.freqZoomIn),
      listenFreqZoomOut(actions.freqZoomOut),
      listenTimeZoomIn(actions.timeZoomIn),
      listenTimeZoomOut(actions.timeZoomOut),
      listenMenuSelectAllTracks(actions.selectAll),
      getCurrentWindow().onDragDropEvent(({ payload }) => {
        if (payload.type === "over") actions.dragOver(payload.position.y);
        else if (payload.type === "drop") actions.drop(payload.paths, payload.position.y);
        else if (payload.type === "leave") actions.dragLeave();
      }),
    ];
    const resets = listenMenuResetAxisRange(
      new Map([
        ["freqAxis", actions.resetHzRange],
        ["ampAxis", actions.resetAmpRange],
        ["timeRuler", actions.fitTimeline],
      ]),
    );
    return () => {
      subscriptions.forEach((listener) => listener.then((stop) => stop()));
      resets.then((listeners) => listeners.forEach((stop) => stop()));
    };
  },
};
