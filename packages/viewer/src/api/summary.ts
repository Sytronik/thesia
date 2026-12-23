import type { TrackSummary } from "./host";
type ReadSummary = (trackId: number) => Promise<TrackSummary | null>;

export function summaryReader(trackId: number, read: ReadSummary) {
  // Share the in-flight request too. During import it can span several snapshots.
  let pending: Promise<TrackSummary | null> | undefined;
  return () => {
    pending ??= read(trackId).then(
      (summary) => {
        if (!summary) pending = undefined;
        return summary;
      },
      (error) => {
        pending = undefined;
        throw error;
      },
    );
    return pending;
  };
}
