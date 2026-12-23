import type { ViewerHost, UserSettings } from "@thesia/viewer/api/host";
import * as backend from "./backend-wrapper";

export const desktopViewerHost: ViewerHost<
  { path: string },
  backend.DesktopChange,
  Partial<UserSettings>,
  backend.DesktopChange
> = {
  addTracks: backend.addTracks,
  removeTracks: backend.removeTracks,
  updateUserSettings: async ({ specSetting, dBRange }) => {
    if (specSetting) await backend.setSpecSetting(specSetting);
    if (dBRange !== undefined) await backend.setdBRange(dBRange);
  },
  getAudioRenderMetadata: backend.getAudioRenderMetadata,
  getWaveformTile: backend.getWaveformTile,
  getSpectrogramTile: backend.getSpectrogramTile,
  getLimiterGainEnvelope: backend.getLimiterGainEnvelope,
  showAxisContextMenu: backend.showAxisContextMenu,
};
