import type { ViewerHost, UserSettings } from "@thesia/viewer/api/host";
import * as backend from "./backend-wrapper";

type DesktopTrackSource = { id: number; path: string };

export const desktopViewerHost: ViewerHost<DesktopTrackSource, number[], Partial<UserSettings>> = {
  addTracks: (sources) =>
    backend.addTracks(
      sources.map(({ id }) => id),
      sources.map(({ path }) => path),
    ),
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
