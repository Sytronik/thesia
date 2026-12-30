# Behavior baseline

Use this checklist to test the desktop app and VS Code extension for regressions.
Start with fresh profiles and copies of the fixtures. Keep the same display size,
scale, audio sink and software renderer when comparing builds. See the
[host contracts](host-contracts.md) for persistence and cache invalidation rules.

| Exercise | Desktop | VS Code |
| --- | --- | --- |
| Open `sample_48k.wav`, then `stereo/sample_48k.wav` | One mono and one stereo label at 48 kHz, three channel plots on one time axis. Check startup arguments, second launch, menu and picker. | Explorer **Open in Thesia...** appends to the chosen tab. **Open in New Thesia Tab** creates another tab. Same basenames get distinguishing directory suffixes. **Open With → Thesia** and default editor opens select the matching track in the most recent tab containing that file. |
| Reopen the same absolute path, then add `invalid_audio.wav` | Reload in place. **File Open Error** separates invalid formats from unsupported drop extensions. Refresh once per batch, even for an existing path. | Existing URI refreshes in place. Report the failed import and keep good tracks. |
| Insert `sample_24k.wav` between the two labels | Drop at the insertion mark. Only drops apply the case-sensitive extension filter. Dialog and association opens append. | Drop into the gap. Explorer appends when using the command. OS drops can create temporary uploads. |
| Select, move and delete | Shift extends and Ctrl or Command toggles. Drag one label and a selection to both ends. Preserve relative order and remove only selected tracks. | Same gestures, plus track context commands. Check that the saved order survives reopening. |
| Replace an open copy with invalid audio and reload, then restore the file | Show the failure on that track. Retry after restoring the copy and check channel count and plot. | Retain the old audio on failure. Retry clears the error. Hiding the tab cancels pending uploads. |
| Fit, zoom, scroll and resize | Fit shows the longest track. Zoom about the pointer, pan in the overview, adjust channel height and drag the divider. Check selection outline, insertion region and adjacent rows for gaps. | Same geometry within the editor. Choose **Fit Timeline** from the context menu, narrow the editor and check the saved zoom and start time after reopening. |
| Edit both axes | Double-click amplitude and each frequency endpoint. Enter commits. Alt or Option-click resets. Check empty state, `1kHz_100samples_sr8kHz.wav` and long audio. | Same, including keyboard access to axis actions. |
| Change blend, dB range, STFT, normalization and clipping guard | Check effective controls after loading ends, after restart and against settings.json. Verify revision scope against the host contracts. | Check the reopened tab uses the latest saved settings. Verify display changes leave audio playing. |
| Play and seek | Select a long track, press Space, click the plot, jump and switch tracks. Compare playback time, pause, then play from the inspection cursor. Check native menu enablement. | Web Audio plays processed chunks. Compare at the same playhead time after switching. Hiding the tab stops playback. |
| Test focus | Enter on a button activates it. Space controls playback. While editing text, neither key should trigger a playback shortcut. | Check the same gestures with Webview focus and compare command palette actions. |
| Close and reopen | Persist analysis preferences, window state and picker path. Startup files come from the OS. | Reopen the workspace and check file order and timeline position in every open tab. Explicitly closed tabs stay closed. Exclude temporary uploads and session-local selection IDs. |

On Linux and Windows, Ctrl+Shift+wheel zooms time and Ctrl+wheel changes height.
On macOS use Option+Shift+wheel and Option+wheel, respectively. Shift+wheel pans.
Check macOS Finder cold and warm opens, Windows accelerators, Remote SSH upload
destination and cleanup, and audible output manually on the corresponding systems.
A virtual sink only verifies playback state. Compare first rendered audio, settled
pixels, tile timing and memory at identical checkpoints.

## Call-count regressions

Run `npm run test:unit` for the host and viewer checks. Run `npm run test:vscode`
against the rebuilt addon for binary layouts, reload outcomes and gain limits.

| Scenario | Expected behavior |
| --- | --- |
| Reorder ten tracks | Zero additional metadata reads. Keep both tile layers. |
| Change dB range with ten tracks | One Desktop settings request. Reuse waveform tiles. |
| Open a summary in multiple views | One read per track and audio revision, including concurrent readers. |
| Send 20 rapid blend inputs | One save after the burst, no addon analysis or full panel snapshots. |
| Remove five selected files | One batch mutation and one durable session write, including the delayed position echo. |
| Append nine distinct files to an open panel | Publish additions progressively without resending the full track list. |
| Skip a panel state revision | Request one full snapshot and resume deltas from its revision. |
| Reload duplicate or missing IDs | Process each ID once. Keep valid audio and report individual failures. |

## Evidence to retain

| Check | Expected observation | Where to verify |
| --- | --- | --- |
| Batch import | Look up paths in input order. Pass repeated new paths through. Reload each existing ID once in the batch. Report unsupported and invalid paths separately. Empty drops return immediately. | [Desktop tests](../tests/desktop.test.mjs) and manual dialog check |
| Order and settings | A move uses the destination index after removal. Hidden IDs return immediately after the dragged label in supplied order. One request returns effective settings. A rejected update clears loading. Blend skips analysis. | Desktop tests, [panel tests](../tests/panel.test.mjs) and real windows |
| Rendering | At a row midpoint a drop goes after that label. A file indicator shifts later rows by 10 CSS pixels. Stale tiles never replace current data. | [Viewport tests](../tests/viewport.test.mjs) cover wheel and tile bounds. Verify row placement and stale frames in both real windows. |
| Processed audio | Compare channel mapping, clipping, signed and unsigned silence, end signal and frame cursor. Check the actual device separately. | [Stream tests](../apps/desktop/src-tauri/src/player/stream.rs), addon smoke test and manual listening |
| Persistence and failures | Restore permanent URIs and position. Check failed reload recovery, JSON and binary results, settings migration and failed writes. | `tests/extension-host.test.mjs`, `scripts/smoke-addon.mjs` and restart checks |

Use macOS ARM64 for the remaining refactor. Run the local desktop bundle
and VS Code Extension Development Host with the macOS addon in isolated
profiles. Exercise both windows with native automation or manually. Use
the same fixtures, window size, display scale, renderer, audio output and
package versions for the Stage A reference and each UI stage. Keep the
[native package workflow](../.github/workflows/windows-ui.yml) for later
platform verification. Keep all three macOS pairs under separate
`dist/ui/<timestamp>/<round>/<app>` paths with the change ID and environment.
Compare plot, loaded, axis, resized, reordered and completion screenshots at
matching checkpoints. The Selenium [driver](../tests/ui/viewer.cjs) records
`paintObservedMsSinceNavigation` after observing the plot. Separately capture
first-render and tile timings, counts, bytes and host RSS from Thesia output
and sample process memory and idle frames after settling and repeated reloads.
Record missing metrics explicitly. Investigate unexplained differences before
advancing. A successful build or virtual sink does not verify the manual cases.
