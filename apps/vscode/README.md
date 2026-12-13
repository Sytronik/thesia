# Thesia

Compare waveforms and spectrograms with a shared time axis. Select audio files in
Explorer and choose **Open in Thesia** to append them to the Thesia tab.
Drop audio files from Explorer or your file manager into the viewer, or use
**Open files**. If VS Code does not forward an Explorer drop, use **Open in Thesia**.

To open an audio file in its own Thesia tab, right-click it in Explorer and
choose **Open With… → Thesia**. To make Thesia the default for that extension,
choose **Open With… → Configure default editor for '*.ext'… → Thesia**.
Thesia supports AAC, FLAC, M4A, MP3, OGA, OGG, Opus, and WAV.

Use **+**, **−**, or **Fit** to change the timeline scale. Drag the time ruler
or use the timeline slider to pan. Ctrl/Command and the mouse wheel zoom around
the pointer. Shift and the wheel scroll the timeline horizontally.

On Remote SSH, install Thesia in the SSH workspace. Explorer files are read on
that host. Files dropped from your computer are uploaded to the temporary
directory shown in the Thesia tab.

The analysis controls adjust waveform and spectrogram blend, dynamic range,
STFT window and time overlap, frequency scale, loudness normalization, and
clipping guard. New tabs start with the most recently saved settings for the
workspace.

Click a track to select it. Shift-click extends the selection, and Ctrl-click
or Command-click toggles a track. Drag a track name to reorder it or use the
move buttons for the current selection. Use **Reload**, **Remove selected**,
and **Track details** for the selected tracks. Opening an already loaded
workspace file refreshes that track.

Drag or resize the lens on the waveform overview to change the visible time
range. Use **Axis ranges** to edit amplitude and frequency limits or change
channel height. Click the time ruler to place the inspection cursor.
