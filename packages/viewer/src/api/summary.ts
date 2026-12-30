import type { TrackSummary, TrackInfo, GuardClippingMode } from "./host";
export type ReadSummary = (trackId: number) => Promise<TrackSummary | null>;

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

export async function formatTrackSummary(
  track: TrackInfo & { getSummary: ReturnType<typeof summaryReader> },
  fileName: string,
  formatNumber: (value: number, precision: number) => string,
  mode?: GuardClippingMode,
): Promise<TrackSummaryData> {
  const summary = track.numChannels ? await track.getSummary() : null;
  const prefix = mode
    ? { Clip: "clipped", ReduceGlobalLevel: "globally reduced", Limiter: "reduced" }[mode] + " by "
    : "";
  return {
    fileName: fileName.replaceAll("\\", "/"),
    time: track.numChannels
      ? new Date(track.durationSec * 1000).toISOString().substring(11, 23)
      : "",
    formatName: summary?.format ?? "",
    bitDepth: summary?.bitDepth ?? "",
    bitrate: summary?.bitrate ?? "",
    sampleRate: track.numChannels ? track.sampleRate / 1000 + " kHz" : "",
    globalLUFS: summary ? formatNumber(summary.globalLUFS ?? -Infinity, 2) + " LUFS" : "",
    guardClipStats:
      summary?.guardClipStats.map(([channelIdx, text]) => [channelIdx, prefix + text]) ?? [],
  };
}
