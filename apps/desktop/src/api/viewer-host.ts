import type { ViewerHost } from "@thesia/viewer/api/host";
import { isWindows } from "src/utils/osSpecifics";
import * as backend from "./backend-wrapper";

export const desktopViewerHost = {
  isWindows: isWindows(),
  addTracks: backend.addTracks,
  removeTracks: backend.removeTracks,
  updateUserSettings: backend.updateUserSettings,
  getAudioRenderMetadata: backend.getAudioRenderMetadata,
  getWaveformTile: backend.getWaveformTile,
  getSpectrogramTile: backend.getSpectrogramTile,
  getLimiterGainEnvelope: backend.getLimiterGainEnvelope,
  showAxisContextMenu: backend.showAxisContextMenu,
} satisfies ViewerHost<{ path: string }, backend.DesktopChange, backend.DesktopChange>;
