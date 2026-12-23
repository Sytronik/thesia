import {
  type AnalysisBounds,
  type UserSettingsPatch,
  decodeBounds,
  decodeSummary,
  type WireSummary,
  type TrackListChange,
  type JsonNumber,
  type TrackChannel,
  type WaveformTileRequest,
  type SpectrogramTileRequest,
} from "@thesia/viewer/api/host";
import type { UserSettings } from "@thesia/viewer/api/host";
export type {
  GuardClippingMode,
  NormalizeTarget,
  NormalizeOnType,
  UserSettings,
} from "@thesia/viewer/api/host";
export { NormalizeOnTypeValues } from "@thesia/viewer/api/host";
import { invoke } from "@tauri-apps/api/core";

import {
  decodeWaveformTile,
  decodeSpectrogramTile,
  type WaveformTile,
  type SpectrogramTile,
} from "@thesia/viewer/api/tiles";
import type { AudioRenderMetadata, AxisKind } from "@thesia/viewer/api/host";
export type {
  AudioRenderMetadata,
  AxisKind,
  FreqScale,
  SpecSetting,
} from "@thesia/viewer/api/host";
export type { WaveformTile, SpectrogramTile } from "@thesia/viewer/api/tiles";

export interface PlayerState {
  isPlaying: boolean;
  positionSec: number;
  eventTimeMs: number;
  trackId: number | null;
  err: string;
}

export interface BackendConstants {
  PLAY_JUMP_SEC: number;
  PLAY_BIG_JUMP_SEC: number;
}

export interface ConstsAndUserSettings {
  constants: BackendConstants;
  userSettings: UserSettings;
}

export async function getLimiterGainEnvelope(trackId: number): Promise<Float32Array | null> {
  const gainSeq = await invoke<number[] | null>("get_limiter_gain_envelope", { trackId });
  if (gainSeq === null) return null;
  return new Float32Array(gainSeq);
}

export async function init(colormapRgba: Uint8Array): Promise<ConstsAndUserSettings> {
  return invoke<ConstsAndUserSettings>("init", { colormapRgba: Array.from(colormapRgba) });
}

export async function updateUserSettings(patch: UserSettingsPatch) {
  const { settings, analysisBounds } = await invoke<{
    settings: UserSettings;
    analysisBounds: AnalysisBounds<JsonNumber>;
  }>("update_user_settings", { patch });
  return { ...settings, analysisBounds: decodeBounds(analysisBounds) };
}

export async function getOpenFilesDialogPath(): Promise<string> {
  return invoke<string>("get_open_files_dialog_path");
}

export async function setOpenFilesDialogPath(path: string): Promise<void> {
  return invoke<void>("set_open_files_dialog_path", { path });
}

export type DesktopChange = TrackListChange & { displayNames: Record<number, string> };
async function mutate(command: string, args: Record<string, unknown>): Promise<DesktopChange> {
  const change = await invoke<TrackListChange<JsonNumber> & Pick<DesktopChange, "displayNames">>(
    command,
    args,
  );
  return { ...change, analysisBounds: decodeBounds(change.analysisBounds) };
}
export const addTracks = (inputs: { path: string }[]) => mutate("add_tracks", { inputs });
export const removeTracks = (trackIds: number[]) => mutate("remove_tracks", { trackIds });
export const reloadTracks = (trackIds: number[]) => mutate("reload_tracks", { trackIds });
export async function getTrackSummary(trackId: number) {
  const summary = await invoke<WireSummary | null>("get_track_summary", { trackId });
  return summary && decodeSummary(summary);
}

export function getAudioRenderMetadata(channels: TrackChannel[]) {
  return invoke<(AudioRenderMetadata | null)[]>("get_audio_render_metadata", { channels });
}
export async function getWaveformTile(request: WaveformTileRequest): Promise<WaveformTile> {
  return decodeWaveformTile(await invoke<ArrayBuffer>("get_waveform_tile", { request }));
}
export async function getSpectrogramTile(
  request: SpectrogramTileRequest,
): Promise<SpectrogramTile> {
  return decodeSpectrogramTile(await invoke<ArrayBuffer>("get_spectrogram_tile", { request }));
}

export async function setVolumedB(volumedB: number): Promise<void> {
  return invoke<void>("set_volume_dB", { volumeDB: volumedB });
}

export async function setTrackPlayer(trackId: number, sec?: number): Promise<void> {
  return invoke<void>("set_track_player", { trackId, sec });
}

export async function seekPlayer(sec: number): Promise<void> {
  return invoke<void>("seek_player", { sec });
}

export async function pausePlayer(): Promise<void> {
  return invoke<void>("pause_player");
}

export async function resumePlayer(): Promise<void> {
  return invoke<void>("resume_player");
}

export async function showEditContextMenu(): Promise<void> {
  return invoke<void>("show_edit_context_menu");
}

export async function showAxisContextMenu(axisKind: AxisKind, id: number): Promise<void> {
  if (axisKind === "dBAxis") return;
  return invoke<void>("show_axis_context_menu", { axisKind, id });
}

export async function showTrackContextMenu(): Promise<void> {
  return invoke<void>("show_track_context_menu");
}

export async function enableEditMenu(): Promise<void> {
  return invoke<void>("enable_edit_menu");
}

export async function disableEditMenu(): Promise<void> {
  return invoke<void>("disable_edit_menu");
}

export async function enableAxisZoomMenu(): Promise<void> {
  return invoke<void>("enable_axis_zoom_menu");
}

export async function disableAxisZoomMenu(): Promise<void> {
  return invoke<void>("disable_axis_zoom_menu");
}

export async function enableRemoveTrackMenu(): Promise<void> {
  return invoke<void>("enable_remove_track_menu");
}

export async function disableRemoveTrackMenu(): Promise<void> {
  return invoke<void>("disable_remove_track_menu");
}

export async function enablePlayMenu(): Promise<void> {
  return invoke<void>("enable_play_menu");
}

export async function disablePlayMenu(): Promise<void> {
  return invoke<void>("disable_play_menu");
}

export async function enableTogglePlayMenu(): Promise<void> {
  return invoke<void>("enable_toggle_play_menu");
}

export async function disableTogglePlayMenu(): Promise<void> {
  return invoke<void>("disable_toggle_play_menu");
}

export async function showPlayMenu(): Promise<void> {
  return invoke<void>("show_play_menu");
}

export async function showPauseMenu(): Promise<void> {
  return invoke<void>("show_pause_menu");
}

export async function showPlayOrPauseMenu(isPlaying: boolean): Promise<void> {
  if (isPlaying) return showPauseMenu();
  return showPlayMenu();
}

export async function changeMenuDepsOnTrackExistence(
  trackExists: boolean,
): Promise<[void, void, void]> {
  if (trackExists) {
    return Promise.all([enableAxisZoomMenu(), enableRemoveTrackMenu(), enablePlayMenu()]);
  }
  return Promise.all([disableAxisZoomMenu(), disableRemoveTrackMenu(), disablePlayMenu()]);
}
