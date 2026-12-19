# Host contracts

## Desktop

The registration list in `apps/desktop/src-tauri/src/lib.rs` and callers under
`apps/desktop/src/api` define the command boundary. Keep names, argument casing,
return types, menu events and context menu commands, including rarely used ones.

- `is_dev` and `init` expose environment, constants and effective user settings.
  Initialization takes RGBA bytes, configures analysis and cache, seeds settings
  and starts the player. `settings.json` stores `specSetting`, `dBRange`, `blend`,
  `commonNormalize` and `commonGuardClipping`. Ignore unknown keys on read with a
  warning. Skip null writes. After initialization `set_user_settings` rejects
  keys missing from the store. `get_open_files_dialog_path` and
  `set_open_files_dialog_path` use `paths.json` key `openFilesDialogPath`.
  Development uses the sample directory and skips path writes.
- Associations allow files in asset scope, set `window.openedFiles` on startup
  and emit `open-files` for later opens. Linux and Windows skip argv[0] and flags.
  macOS converts deep-link file URLs. The frontend consumes startup files once.
- `find_id_by_path` returns −1 on a miss. Pass parallel nonempty IDs and paths
  to `add_tracks`. It returns added IDs. `reload_tracks` returns valid IDs, including
  unchanged files. `remove_tracks` takes IDs. `apply_track_list_changes` returns
  affected `id_channel` strings and updates player sample rate. Keep write jobs serialized.
- Pair getters and setters for `dB_range`, `spec_setting`, `common_normalize` and
  `common_guard_clipping`. Read back effective values before persisting. The last
  two refresh player audio. Blend is a display setting. Preserve validation errors.
- `get_audio_render_metadata`, `get_waveform_tile` and `get_spectrogram_tile` use
  `id_channel`. Metadata can be absent. Tiles are binary IPC responses. Retain
  the path, file name, channel, duration, sample rate, format, statistics, limiter,
  clipping and analysis bounds getters, including tagged JSON numbers.
- `set_volume_dB`, `set_track_player`, `seek_player`, `pause_player` and
  `resume_player` drive the native player. Menu enablement, Play/Pause labels
  and edit, axis and track context menus stay native.

## Extension and Webview

Each panel owns one `NapiSession` constructed with RGBA bytes. `execute` accepts
a camelCase discriminated operation and resolves to a JSON string or binary Buffer.
`addTrack` and `reloadTrack` return exactly `channels`, `duration` (seconds) and
`sampleRate` (Hz). Invalid audio rejects. Failed reload retains the previous track.
`removeTrack` and `setUserSettings` return JSON null. `getAnalysisBounds`,
`getTrackSummary`, `getLimiterGain` and `getMetadata` provide analysis and channel
data. Missing metadata and absent gain return null. Gain has at most 4096 bins.
`getWaveform`, `getSpectrogram` and `getPlaybackChunk` return bytes. Playback
uses planar little-endian processed f32 from startFrame, up to one second and
1 MiB, empty at EOF. Closing terminates the session and rejects further work.

[Protocol types](../packages/vscode-protocol/src/index.ts) define
`{ client, requestId, request }`. Match replies by client and requestId, with
either value or error. Actions, snapshots and import errors carry client. Ignore
stale clients. Ready supplies the colormap. Snapshots include tracks, reloadErrors,
position, userSettings, revision, isRemote and busy. Position and rendering
telemetry travel separately. The host resolves importUris and pickFiles, owns
paths and handles uploadStart, base64 uploadChunk (256 KiB chunks), uploadFinish
and uploadCancel. Check byte counts. Serialize mutations, preserve the audio
queue and limit concurrent tile requests to four.

Global `thesia.userSettings` merges patches including partial specSetting in
write order. Migrate the legacy workspace value only if global settings are
absent, then clear the legacy key. Workspace `thesia.session` and
`thesia.session:<document URI>` store ordered URIs and position. Drop temporary
tracks, trackOrder, selectedTrackIds and selectionAnchorId. Clear empty sessions.
Restore saved URIs first and deduplicate additional inputs in insertion order.

## Revisions and binary layouts

All integers below are little endian. Both headers start with a u64 revision.
Waveform has four u32 fields (bin count, samples per bin, tile index, reserved),
then f32 triples (min, max, representative). Spectrogram has eight u32 fields
(width, height, level X/Y, tile X/Y, origin X/Y), then width × height RGBA pixels.
Compare each tile to the corresponding metadata revision before reuse.

Core counters start at one and wrap past zero. STFT and dB changes invalidate
spectrograms. Track changes, normalization and clipping invalidate both caches.
Applying track changes may additionally invalidate spectrograms. Blend alone
changes neither. Panel revision tracks content and analysis changes separately
from these cache generations. Track audioRevision distinguishes replaced or
reprocessed audio. Display-only changes leave playback intact.
