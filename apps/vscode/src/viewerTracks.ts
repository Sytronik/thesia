import type { AudioTrack, TrackSummary } from "@thesia/viewer/api/host";
import type { Snapshot } from "@thesia/vscode-protocol";

type ReadSummary = (trackId: number) => Promise<TrackSummary | null>;

export type ViewerSnapshot = Omit<Snapshot, "tracks"> & { tracks: ViewerTrack[] };

type ViewerTrack = AudioTrack & {
  getSummary: () => Promise<TrackSummary | null>;
};

function summaryReader(trackId: number, read: ReadSummary) {
  // Share the in-flight request too. During import it can span several snapshots.
  let pending: Promise<TrackSummary | null> | undefined;
  return () => {
    pending ??= read(trackId).then((summary) => {
      if (!summary) pending = undefined;
      return summary;
    });
    return pending;
  };
}

export function reconcileTracks(previous: ViewerTrack[], tracks: AudioTrack[], read: ReadSummary) {
  const byId = new Map(previous.map((track) => [track.trackId, track]));
  return tracks.map((track) => {
    const old = byId.get(track.trackId);
    if (old && old.audioRevision === track.audioRevision) {
      // Keep playback running through display-only updates and reuse the summary on renames.
      return old.displayName === track.displayName ? old : { ...track, getSummary: old.getSummary };
    }
    return { ...track, getSummary: summaryReader(track.trackId, read) };
  });
}
