import type { ViewerHost } from "@thesia/viewer/api/host";
import * as backend from "./backend-wrapper";

export const desktopViewerHost = {
  addTracks: backend.addTracks,
  removeTracks: backend.removeTracks,
  updateUserSettings: backend.updateUserSettings,
  getAudioRenderMetadata: backend.getAudioRenderMetadata,
  getWaveformTile: backend.getWaveformTile,
  getSpectrogramTile: backend.getSpectrogramTile,
  getLimiterGainEnvelope: backend.getLimiterGainEnvelope,
  showAxisContextMenu: backend.showAxisContextMenu,
} satisfies ViewerHost<{ path: string }, backend.DesktopChange, backend.DesktopChange>;
