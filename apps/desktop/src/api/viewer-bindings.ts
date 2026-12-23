import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ViewerBindings } from "@thesia/viewer/prototypes/MainViewer/MainViewer";
import { isApple } from "../utils/osSpecifics";
import BackendAPI, {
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

export const desktopBindings: Omit<ViewerBindings, "fetchData"> = {
  isApple: isApple(),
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
