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
- `add_tracks` accepts ordered `{ path }` inputs. Compare canonical paths with the pre-import list, reload matches once and allocate free IDs for new entries. Repeated new paths remain distinct. Each edit returns added and updated TrackInfo records, removedIds, analysisBounds, invalidPaths and the changedIds, unchangedIds and failedIds of reloads. Desktop also returns displayNames when membership changes. A single write worker finalizes each batch and queues the sample rate.
- `get_track_summary` returns format, bitDepth, bitrate, globalLUFS and guardClipStats. Share pending and completed reads per trackId and audioRevision.
- `update_user_settings` merges a partial patch, validates and saves effective settings on the write worker, and returns settings and bounds. Save failure leaves the previous session intact. Blend is immediate in the viewer and saved after 150 ms of inactivity or at edit end or hide.
- `get_audio_render_metadata`, `get_waveform_tile` and `get_spectrogram_tile` accept structured requests with numeric `trackId` and `channel`. Metadata accepts a channels array and returns nullable entries in order. Both viewports share one batch and retry missing channels. Limiter envelopes preserve minima in up to 4096 bins. Tiles are binary IPC responses. Retain
  the path, file name, channel, duration, sample rate, format, statistics, limiter,
  clipping and analysis bounds getters, including tagged JSON numbers.
- `set_volume_dB`, `set_track_player`, `seek_player`, `pause_player` and
  `resume_player` drive the native player. Menu enablement, Play/Pause labels
  and edit, axis and track context menus stay native.

## Extension and Webview

Each panel owns one `NapiSession` constructed with RGBA bytes. `execute` accepts
a camelCase discriminated operation and resolves to a JSON string or binary Buffer.
`addTrack` and `reloadTrack` return null for unchanged audio, otherwise exactly `channels`, `durationSec` (seconds) and
`sampleRate` (Hz). Invalid audio rejects. Failed reload retains the previous track.
`removeTrack` and `setUserSettings` return JSON null. `getAnalysisBounds`,
`getTrackSummary`, `getLimiterGainEnvelope` and `getAudioRenderMetadata` provide analysis and channel
data. Missing metadata and absent gain return null. Gain has at most 4096 bins.
`getWaveformTile`, `getSpectrogramTile` and `getPlaybackChunk` return bytes. Playback
uses planar little-endian processed f32 from startFrame, up to one second and
1 MiB, empty at EOF. Closing terminates the session and rejects further work.

[Protocol types](../packages/vscode-protocol/src/index.ts) define
`{ client, requestId, request }`. Match replies by client and requestId, with
either value or error. Actions, snapshots and import errors carry client. Ignore
stale clients. Ready supplies the colormap. Use full snapshots at initialization, client replacement, visibility restoration and explicit getSnapshot recovery. Each delta advances stateRevision by one. Skip stale messages and request a snapshot after a gap. Snapshots include tracks, reloadErrors,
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

## Desktop command and event index

The remaining registered getters are `get_limiter_gain`, `get_max_dB`,
`get_min_dB`, `get_max_track_hz`, `get_longest_track_length_sec`,
`get_channel_counts`, `get_length_sec`, `get_sample_rate`, `get_format_info`,
`get_global_lufs`, `get_rms_dB`, `get_max_peak_dB`, `get_guard_clip_stats`,
`get_path` and `get_file_name`. Each of `edit_menu`, `axis_zoom_menu`,
`remove_track_menu`, `play_menu` and `toggle_play_menu` has both an `enable_`
and a `disable_` command. Keep `show_play_menu`, `show_pause_menu`,
`show_edit_context_menu`, `show_axis_context_menu` and `show_track_context_menu`.

- The main window receives unit events `open-audio-tracks`, `edit-delete`,
  `freq-zoom-in`, `freq-zoom-out`, `time-zoom-in`, `time-zoom-out`,
  `remove-selected-tracks`, `select-all-tracks`, `toggle-play` and
  `rewind-to-front`. Axis events use `edit-amp-range-<id>`,
  `edit-freq-upper-limit-<id>`, `edit-freq-lower-limit-<id>` or
  `reset-axis-range-<kind>`. Reload, devtools and help are handled natively.
- `jump-player` carries `rewind`, `fast-forward`, `rewind-big` or
  `fast-forward-big`. `player-state-changed` carries `isPlaying`, `positionSec`,
  `eventTimeMs`, nullable `trackId` and `err`. Preserve snapshot suppression.

## Panel lifetime and request ordering

`thesia.open` reuses the shared `thesia.panel`. Custom read-only editors own
independent panels. Commands named `thesia.<action>` forward the protocol's
`VIEWER_ACTIONS` to the active panel. Each `ready` selects the client and
replays accumulated errors (last 100). Only the first initializes the addon.
Allow `viewerError` from old clients to resolve pending initialization. Suppress stale replies and
defer snapshots until opening completes. Publish busy only on entering and leaving the queue, including failures. Showing a hidden panel republishes state.

| Request family | Boundary |
| --- | --- |
| `importUris`, `pickFiles`, `reloadTracks`, `removeTracks`, `ignoreReloadError` | Accept file and vscode-remote URIs on the workspace host. Only the host issues `add`. Reopening a URI reloads it. Dismissing an error leaves audio alone. |
| `uploadStart`, `uploadChunk`, `uploadCancel`, `uploadFinish` | Require positive safe sizes and unique pending keys. Write private files on the extension host. Cancel pending uploads on hide. Transfer directory ownership only after successful import. Remove owned files on track removal or disposal. |
| `config`, `position` | Merge and validate settings. Exclude blend from addon configuration and omit unchanged audio options. Save position in workspace state. |
| `analysisBounds`, `limiterGain`, `summary`, `metadata`, `waveform`, `spectrogram` | Wait for mutations, then recheck visibility, client and track/channel where applicable. Tiles release slots on success or failure. |
| `playbackChunk` | Wait for the last audio-affecting mutation. Display changes alone do not block reads. |
| `firstRender`, `tileTiming` | Report rendering telemetry to the output channel. |

JSON replies are parsed. Binary replies copy only the Buffer's bytes to an
ArrayBuffer. Disposal closes the addon once, releases readiness waiters,
suppresses further posts and waits for mutations before deleting imported files.
