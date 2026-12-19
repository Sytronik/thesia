# Behavior baseline

Use this checklist to test the desktop app and VS Code extension for regressions.
Start with fresh profiles and copies of the fixtures. Keep the same display size,
scale, audio sink and software renderer when comparing builds. See the
[host contracts](host-contracts.md) for persistence and cache invalidation rules.

| Exercise | Desktop | VS Code |
| --- | --- | --- |
| Open `sample_48k.wav`, then `stereo/sample_48k.wav` | One mono and one stereo label at 48 kHz, three channel plots on one time axis. Check startup arguments, second launch, menu and picker. | Explorer **Open in Thesia** appends to the shared tab. Same basenames get distinguishing directory suffixes. **Open With → Thesia** opens an independent editor. |
| Reopen the same absolute path, then add `invalid_audio.wav` | Reload in place. **File Open Error** separates invalid formats from unsupported drop extensions. Refresh once per batch, even for an existing path. | Existing URI refreshes in place. Report the failed import and keep good tracks. |
| Insert `sample_24k.wav` between the two labels | Drop at the insertion mark. Only drops apply the case-sensitive extension filter. Dialog and association opens append. | Drop into the gap. Explorer appends when using the command. OS drops can create temporary uploads. |
| Select, move and delete | Shift extends and Ctrl or Command toggles. Drag one label and a selection to both ends. Preserve relative order and remove only selected tracks. | Same gestures, plus track context commands. Check that the saved order survives reopening. |
| Replace an open copy with invalid audio and reload, then restore the file | Show the failure on that track. Retry after restoring the copy and check channel count and plot. | Retain the old audio on failure. Retry clears the error. Hiding the tab cancels pending uploads. |
| Fit, zoom, scroll and resize | Fit shows the longest track. Zoom about the pointer, pan in the overview, adjust channel height and drag the divider. Check selection outline, insertion region and adjacent rows for gaps. | Same geometry within the editor. Run **Thesia: Fit Timeline**, narrow the editor and check the saved zoom and start time after reopening. |
| Edit both axes | Double-click amplitude and each frequency endpoint. Enter commits. Alt or Option-click resets. Check empty state, `1kHz_100samples_sr8kHz.wav` and long audio. | Same, including keyboard access to axis actions. |
| Change blend, dB range, STFT, normalization and clipping guard | Check effective controls after loading ends, after restart and against settings.json. Verify revision scope against the host contracts. | Check a second tab takes the latest saved settings. Existing panels have separate sessions. Verify display changes leave audio playing. |
| Play and seek | Select a long track, press Space, click the plot, jump and switch tracks. Compare playback time, pause, then play from the inspection cursor. Check native menu enablement. | Web Audio plays processed chunks. Compare at the same playhead time after switching. Hiding the tab stops playback. |
| Test focus | Enter on a button activates it. Space controls playback. While editing text, neither key should trigger a playback shortcut. | Check the same gestures with Webview focus and compare command palette actions. |
| Close and reopen | Persist analysis preferences, window state and picker path. Startup files come from the OS. | Restore workspace URIs in display order and timeline position. Separate custom editors retain their own sessions. Exclude temporary uploads and session-local selection IDs. |

On Linux and Windows, Ctrl+Shift+wheel zooms time and Ctrl+wheel changes height.
On macOS use Option+Shift+wheel and Option+wheel, respectively. Shift+wheel pans.
Check macOS Finder cold and warm opens, Windows accelerators, Remote SSH upload
destination and cleanup, and audible output manually on the corresponding systems.
A virtual sink only verifies playback state. Compare first rendered audio, settled
pixels, tile timing and memory at identical checkpoints.
