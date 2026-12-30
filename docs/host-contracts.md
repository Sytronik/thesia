# Host contracts

## Shared data and requests

[Viewer types](../packages/viewer/src/api/host.ts) mirror the serialized
[Rust contracts](../crates/core/src/contracts.rs). Track mutations return a
`TrackListChange` with `added` and `updated` records, `removedIds`,
`analysisBounds`, `analysisChanged`, `invalidPaths`, and reload outcomes.
Each record contains `trackId`, `numChannels`, `durationSec`, `sampleRate` in Hz
and `audioRevision`. Derive timeline dimensions from these records independently
of row order. Reload each ID once. Report `changedIds`, `unchangedIds` and
`failedIds` separately. Missing IDs fail and decode failures retain prior audio.

A summary contains `format`, `bitDepth`, `bitrate`, `globalLUFS` and
`guardClipStats`. Share pending and completed reads per track and audio revision.
A display name change preserves the summary and playback. Encode loudness and
analysis bounds (`mindB`, `maxdB`) as tagged JSON numbers. Finite values carry
a numeric `value`. The other tags are `Infinity`, `NegInfinity` and `NaN`.

Use numeric `{ trackId, channelIdx }` pairs. Both viewports share batched metadata
reads and retry missing entries. Results follow request order with null for
missing channels. Metadata includes `numSamples` and `numWaveformTileBins`.
Tile requests add named `level` and `tileIdx` fields for
waveforms or `levelX`, `levelY`, `tileXIdx` and `tileYIdx` for spectrograms.
Limiter gain is null when absent. Otherwise the envelope preserves minima
in at most 4,096 bins.

Both viewers apply blend immediately and save the last value after 150 ms of
inactivity, when editing ends or when the viewer hides. `updateUserSettings`
accepts partial patches including partial `specSetting` and returns effective
settings. Skip unchanged values and clear loading on failure.

## Desktop

The registration list in `apps/desktop/src-tauri/src/lib.rs` and callers under
`apps/desktop/src/api` define the command boundary. Keep names, argument casing,
return types, menu events and context menu commands, including rarely used ones.

- `is_dev` and `init` expose environment, constants and effective user settings.
  Initialization takes RGBA bytes, configures analysis and cache, seeds settings
  and starts the player. `settings.json` stores `specSetting`, `dBRange`, `blend`,
  `commonNormalize` and `commonGuardClipping`. Ignore unknown keys on read with a
  warning. Skip null writes. If seeding fails, log a warning and start with the
  effective settings. `update_user_settings` rejects unknown patch keys before
  merging and checks store keys before saving. `get_open_files_dialog_path` and
  `set_open_files_dialog_path` use `paths.json` key `openFilesDialogPath`.
  Development uses the sample directory and skips path writes.
- Associations allow files in asset scope, set `window.openedFiles` on startup
  and emit `open-files` for later opens. Linux and Windows skip argv[0] and flags.
  macOS converts deep-link file URLs. The frontend consumes startup files once.
- `add_tracks` accepts ordered `{ path }` inputs. Compare canonical paths against
  the pre-import list. Allocate free IDs for new entries, keeping repeated new
  paths distinct. `reload_tracks` and `remove_tracks` accept `trackIds`.
  The write worker finalizes analysis once per changed batch and queues the
  player sample rate. Refresh the playback buffer for added and updated IDs
  because a new track can reuse a removed ID. Membership changes also return
  `displayNames`.
- `update_user_settings` validates and saves the merged settings on the write
  worker before applying analysis changes. It returns settings and bounds.
  A failed save leaves the previous session intact.
- `get_track_summary` and `get_limiter_gain_envelope` accept `trackId`.
  `get_audio_render_metadata` accepts `channels`. `get_waveform_tile` and
  `get_spectrogram_tile` take a structured `request` and return binary tiles.
- `set_volume_dB`, `set_track_player`, `seek_player`, `pause_player` and
  `resume_player` drive the native player. Menu enablement, Play/Pause labels
  and edit, axis and track context menus stay native.

## Extension and Webview

Each panel owns one `NapiSession` constructed with RGBA bytes. `execute` accepts
a camelCase discriminated operation and resolves to a JSON string or binary Buffer.
The host supplies IDs and paths for `addTrack`. Invalid audio rejects.
`reloadTracks` and `removeTracks` take a batch of IDs. Each edit returns
the shared track change. `updateUserSettings` receives changed analysis and
audio options and returns effective analysis settings and bounds.
`getTrackSummary`, `getLimiterGainEnvelope` and `getAudioRenderMetadata`
use the shared data formats.
`getWaveformTile`, `getSpectrogramTile` and `getPlaybackChunk` return bytes. Playback
uses planar little-endian processed f32 from `startFrameIdx`, up to one second and
1 MiB, empty at EOF. Closing terminates the session and rejects further work.

[Protocol types](../packages/vscode-protocol/src/index.ts) define
`{ client, requestId, request }`. Match replies by client and requestId, with
either value or error. Actions, snapshots and import errors carry client. Ignore
stale clients. Ready supplies the colormap. Send full snapshots on initialization,
client replacement, visibility restoration and explicit `getSnapshot` recovery.
Each full snapshot carries a `sessionId` that stays stable across Webview
recreation. Restore the local position, including selection and anchor, only
when that ID matches. Otherwise use the host position.
Each delta advances `stateRevision` by one. Skip stale updates and request a
snapshot after a gap. Send changed tracks, removed IDs, settings, bounds,
reload errors and busy transitions only when needed. Position and rendering
telemetry travel separately. The host resolves importUris and pickFiles, owns
paths and handles uploadStart, base64 uploadChunk (256 KiB chunks), uploadFinish
and uploadCancel. Check byte counts. Serialize mutations, preserve the audio
queue and limit concurrent tile requests to four.

Global `thesia.userSettings` supplies defaults for new tabs. Open tabs keep
their own settings. Each window serializes writes and merges patches (including
partial `specSetting`) into the latest observed settings. Check global storage
when opening a tab and before each write. Increment `revision` on each write
and ignore older revisions, treating unversioned settings as revision zero.
Use a per-window `writerId` to recognize local writes in Memento. Only accept
those writes after storage succeeds. A failed edit stays in the open panel,
but later unrelated changes must not save it. Explicit retries are allowed.
Migrate the legacy workspace value only if global settings are
absent, then clear the legacy key. Workspace `thesia.session` stores ordered URIs and timeline position for tab 1.
Additional tabs use `thesia.session.<number>`. Drop temporary
tracks, trackOrder, selectedTrackIds and selectionAnchorId. Keep empty lists for open tabs. Clear the key when a user closes a tab.
Restore saved URIs first and deduplicate additional inputs in insertion order.

## Revisions and binary layouts

All integers below are little endian. Both headers start with a u64 revision.
Waveform has four u32 fields (bin count, samples per bin, tile index, reserved),
then f32 triples (min, max, representative). Spectrogram has eight u32 fields
(width, height, level X/Y, tile X/Y, origin X/Y), then width × height RGBA pixels.
Compare each tile to the corresponding metadata revision before reuse.

Tile revision counters start at one and skip zero. A changed track invalidates
its own layers. A change in the common bounds or maximum sample rate also
invalidates every spectrogram. STFT and dB changes affect only spectrograms.
Normalization and clipping invalidate both layers. Blend and row order leave
both caches intact. `analysisRevision` tracks global metadata invalidation.
While waiting for the new analysis, reuse only unchanged waveforms.
`revision` tracks content and analysis changes in the panel. `audioRevision`
distinguishes replaced or reprocessed audio, including reused IDs.

## Desktop menus and events

Each of `edit_menu`, `axis_zoom_menu`,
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

`thesia.open` targets a chosen tab. Custom editor opens prefer the most recently active tab containing the URI and fall back to the last active tab. Reopening a single file selects its track after the webview is ready.
Workspace startup restores one panel per saved tab, including empty tabs.
Commands named `thesia.<action>` forward the protocol's
`VIEWER_ACTIONS` to the active panel. Each `ready` selects the client and
replays accumulated errors (last 100). Only the first initializes the addon.
Allow `viewerError` from old clients to resolve pending initialization. Suppress stale replies and
defer snapshots until opening completes. Publish busy only on entering and leaving the queue, including failures. Showing a hidden panel republishes state.

| Request family | Boundary |
| --- | --- |
| `importUris`, `pickFiles`, `reloadTracks`, `removeTracks`, `ignoreReloadError` | Accept file and vscode-remote URIs on the workspace host. Only the host issues `addTrack`. Reopening a URI reloads it. Dismissing an error leaves audio alone. |
| `uploadStart`, `uploadChunk`, `uploadCancel`, `uploadFinish` | Require positive safe sizes and unique pending keys. Write private files on the extension host. Cancel pending uploads on hide. Transfer directory ownership only after successful import. Remove owned files on track removal or disposal. |
| `updateUserSettings`, `position` | Merge and validate settings. Exclude blend from addon configuration and omit unchanged audio options. Skip unchanged durable session writes. |
| `getLimiterGainEnvelope`, `getTrackSummary`, `getAudioRenderMetadata`, `getWaveformTile`, `getSpectrogramTile` | Wait for mutations, then recheck visibility, client and track/channel where applicable. Tiles release slots on success or failure. |
| `getPlaybackChunk` | Wait for the last audio-affecting mutation. Display changes alone do not block reads. |
| `firstRender`, `tileTiming` | Report rendering telemetry to the output channel. |

JSON replies are parsed. Binary replies copy only the Buffer's bytes to an
ArrayBuffer. Disposal closes the addon once, releases readiness waiters,
suppresses further posts and waits for mutations before deleting imported files.
