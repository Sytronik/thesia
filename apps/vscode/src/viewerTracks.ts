import type { AudioTrack } from "@thesia/viewer/api/host";
import type { Snapshot } from "@thesia/vscode-protocol";
import { summaryReader, type ReadSummary } from "@thesia/viewer/api/summary";
export type ViewerSnapshot = Omit<Snapshot, "tracks"> & { tracks: ViewerTrack[] };

type ViewerTrack = AudioTrack & {
  playback: AudioTrack;
  getSummary: ReturnType<typeof summaryReader>;
};

export function reconcileTracks(previous: ViewerTrack[], tracks: AudioTrack[], read: ReadSummary) {
  const byId = new Map(previous.map((track) => [track.trackId, track]));
  return tracks.map((track) => {
    const old = byId.get(track.trackId);
    if (old && old.audioRevision === track.audioRevision) {
      // Keep playback running through display-only updates and reuse the summary on renames.
      return old.displayName === track.displayName
        ? old
        : { ...old, displayName: track.displayName };
    }
    return { ...track, playback: track, getSummary: summaryReader(track.trackId, read) };
  });
}
