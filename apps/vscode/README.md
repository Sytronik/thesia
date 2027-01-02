# Thesia

Compare waveforms and spectrograms on a shared time axis. In Explorer, select
audio files and choose **Open in Thesia...** to pick a destination tab or
**Open in New Thesia Tab** to start a separate comparison. If no tabs are
open, either action creates one. You can also drop files between tracks or
use the **+** button below the track list.

Use **Thesia: New Tab** in the Command Palette to start with an empty tab.
**Thesia: Show Tab...** lets you find a tab by its number or file names.

**Open With… → Thesia** selects and reloads an existing track in the most
recently used tab containing that file. New files go to the most recently
used Thesia tab.
To make this the default for a file type,
choose **Open With… → Configure default editor for '*.ext'… → Thesia**.
Thesia supports AAC, FLAC, M4A, MP3, OGA, OGG, and WAV.

Alt/Option-click the time ruler or choose **Fit Timeline** from the context menu to show the full
timeline. Drag the time ruler or the overview lens to pan. Vertical scrolling
moves through tracks.
Horizontal scrolling or Shift+wheel pans the timeline.

| Gesture over the plot | macOS | Windows and Linux |
| --- | --- | --- |
| Zoom time around the pointer | Pinch or Option+Shift+wheel | Ctrl+Shift+wheel |
| Adjust channel height around the pointer | Option+wheel or Shift+pinch | Ctrl+wheel |

On Remote SSH, install Thesia in the SSH workspace. Explorer files are read on
that host. When you drop files from your computer, VS Code shows the remote
host and temporary directory. Choose **Upload** to send all files in the drop
or **Cancel** to keep them local.

Use the slider in the top bar to mix the waveform and spectrogram.
The slider stays visible when you hide the controls with the top-left button.
The controls panel adjusts dynamic range, STFT window and time overlap,
frequency scale, loudness normalization, and clipping guard. New tabs use the
latest analysis settings across workspaces.

Reopening the workspace restores all open Thesia tabs with their own file
lists, display order, timeline position and zoom. Closing a tab discards its
saved list without deleting the audio files.
If a saved file cannot be opened, its row stays in place. Choose **Reload**
to try again or **Close** to remove it from the session.
Temporary uploads cannot be restored after the tab closes.

Click a track to select it. Shift-click extends the selection, and Ctrl-click
or Command-click toggles a track. Drag a track label to reorder the selection.
Drag the divider to resize the labels. Right-click a label to move, reload or
remove selected tracks, or press Delete or Backspace to remove them.
Track labels show duration, sample rate, format, loudness, and available
clipping information. Files with
the same name show the parent directories needed to tell them apart. Opening
an already loaded workspace file refreshes that track.

Double-click the amplitude axis or the top or bottom of the frequency axis
to edit its range. Drag the axes to adjust their ranges, or Alt/Option-click
an axis to reset it. Tab to the axis actions to edit or reset with the keyboard.
The time ruler shows the current time unit, and the spectrogram has a vertical
dB scale.

Click the time ruler or plot to place the inspection cursor. Drag in the plot
to move it, or edit the time in the top bar. Comma and period step by one
second, or five seconds with Shift. The outline marks the track shown in the
overview.

**Enter** returns to the beginning. When a button has focus, **Enter** activates
that button and **Space** still controls playback. Both playback shortcuts are
inactive while you edit a text field.

Press **Space** or click **Play** to listen to the outlined track from the
inspection cursor. Pause and play again to repeat from that cursor. While
playing, click the ruler or plot, edit the time, or use the same jump keys
to seek. Select another track by its label or with Up/Down to compare it at
the current playback time. The timeline follows the playhead until you pan.

The volume control ranges from −36 to 0 dB. Enter a value or drag the slider.
Double-click or Alt/Option-click the slider to reset it to 0 dB. Playback
includes normalization and clipping protection. On Remote SSH the extension
streams the processed audio to your local machine. Hiding the tab stops playback.

Use Left/Right to pan and Up/Down to select tracks. Add Shift for larger
pan steps or to extend track selection. Ctrl/Command with Left/Right adjusts
time zoom, and Ctrl/Command with Up/Down adjusts channel height.
