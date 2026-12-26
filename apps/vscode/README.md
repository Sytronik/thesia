# Thesia

Compare waveforms and spectrograms with a shared time axis. Select audio files in
Explorer and choose **Open in Thesia** to append them to the Thesia tab.
Drop audio files between tracks or use the **+** button below the track list.
If VS Code does not forward an Explorer drop, use **Open in Thesia**.

To open an audio file in its own Thesia tab, right-click it in Explorer and
choose **Open With… → Thesia**. To make Thesia the default for that extension,
choose **Open With… → Configure default editor for '*.ext'… → Thesia**.
Thesia supports AAC, FLAC, M4A, MP3, OGA, OGG, Opus, and WAV.

Alt/Option-click the time ruler or run **Thesia: Fit Timeline** to show the full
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

The analysis controls adjust waveform and spectrogram blend, dynamic range,
STFT window and time overlap, frequency scale, loudness normalization, and
clipping guard. New tabs use the latest analysis settings across workspaces.

VS Code restores open Thesia tabs when it restores the workspace.
Running **Open in Thesia** again also restores the track list,
display order, timeline position and zoom. Files selected in Explorer are
added to that list. Individual audio editors remember separate sessions.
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

The Command Palette also offers **Thesia: Play or Pause**, **Thesia: Go to
Beginning**, and commands to rewind or fast-forward by one or five seconds.

Use Left/Right to pan and Up/Down to select tracks. Add Shift for larger
pan steps or to extend track selection. Ctrl/Command with Left/Right adjusts
time zoom, and Ctrl/Command with Up/Down adjusts channel height.
