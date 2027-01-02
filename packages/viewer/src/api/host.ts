import type { SpectrogramTile, WaveformTile } from "./tiles";

export type AxisKind = "timeRuler" | "ampAxis" | "freqAxis" | "dBAxis";

export type FreqScale = "Linear" | "Mel";

export interface SpecSetting {
  winMillisec: number;
  tOverlap: number;
  fOverlap: number;
  freqScale: FreqScale;
}

export type AudioRenderMetadata = {
  waveformRevision: number;
  spectrogramRevision: number;
  sampleRate: number;
  numSamples: number;
  durationSec: number;
  isClipped: boolean;
  spectrogramWidth: number;
  spectrogramHeight: number;
  numWaveformTileBins: number;
  spectrogramTileSize: number;
};

export interface TrackChannel {
  trackId: number;
  channelIdx: number;
}
export interface WaveformTileRequest extends TrackChannel {
  level: number;
  tileIdx: number;
}
export interface SpectrogramTileRequest extends TrackChannel {
  levelX: number;
  levelY: number;
  tileXIdx: number;
  tileYIdx: number;
}

export interface TileHost {
  readonly isWindows: boolean;
  getAudioRenderMetadata(channels: TrackChannel[]): Promise<(AudioRenderMetadata | null)[] | null>;
  getWaveformTile(request: WaveformTileRequest): Promise<WaveformTile | null>;
  getSpectrogramTile(request: SpectrogramTileRequest): Promise<SpectrogramTile | null>;
  showAxisContextMenu?(kind: AxisKind, trackId: number): Promise<void>;
  getLimiterGainEnvelope?(trackId: number): Promise<Float32Array | null>;
  maxNumConcurrentTiles?: number;
}

export interface TimelinePosition {
  startSec: number;
  zoom: number;
  scrollTop: number;
  rowHeight?: number;
  cursorSec?: number;
  volume_dB?: number;
  dividerWidth?: number;
  ampRange?: [number, number];
  hzRange?: [number, number | null];
  selectedTrackIds?: number[];
  selectionAnchorId?: number;
  trackOrder?: number[];
}

export interface TrackInfo {
  trackId: number;
  /** Zero reserves a saved track row until its audio can be loaded. */
  numChannels: number;
  durationSec: number;
  sampleRate: number;
  audioRevision: number;
}

export interface TrackListChange<T = number> {
  added: TrackInfo[];
  updated: TrackInfo[];
  removedIds: number[];
  analysisBounds: AnalysisBounds<T>;
  analysisChanged: boolean;
  changedIds: number[];
  unchangedIds: number[];
  failedIds: number[];
  invalidPaths: string[];
}

export interface AudioTrack extends TrackInfo {
  name: string;
  source: string;
  displayName?: string;
}

export type GuardClippingMode = "Clip" | "ReduceGlobalLevel" | "Limiter";

export const NormalizeOnTypeValues = ["LUFS", "RMSdB", "PeakdB"] as const;
export type NormalizeOnType = (typeof NormalizeOnTypeValues)[number];
export type NormalizeTarget =
  | { type: "Off" }
  | {
      type: NormalizeOnType;
      target: number;
    };

export interface UserSettings {
  specSetting: SpecSetting;
  blend: number;
  controlsVisible: boolean;
  dBRange: number;
  commonGuardClipping: GuardClippingMode;
  commonNormalize: NormalizeTarget;
}

export type UserSettingsPatch = Partial<Omit<UserSettings, "specSetting">> & {
  specSetting?: Partial<SpecSetting>;
};
export interface ViewerHost<Source, AddResult = void, RemoveResult = void> extends TileHost {
  addTracks(sources: Source[]): Promise<AddResult>;
  removeTracks(ids: number[]): Promise<RemoveResult>;
  updateUserSettings(patch: UserSettingsPatch): Promise<UserSettings>;
}

export interface TrackSummary {
  format: string;
  bitDepth: string;
  bitrate: string;
  globalLUFS: number;
  guardClipStats: [number, string][];
}

export type NonFiniteFloatTypes = "Infinity" | "NegInfinity" | "NaN";
export type JsonNumber = { type: "Finite"; value: number } | { type: NonFiniteFloatTypes };

export function jsonNumberToNumber(value: JsonNumber) {
  switch (value.type) {
    case "Finite":
      return value.value;
    case "Infinity":
      return Number.POSITIVE_INFINITY;
    case "NegInfinity":
      return Number.NEGATIVE_INFINITY;
    case "NaN":
      return Number.NaN;
  }
}

export type AnalysisBounds<T = number> = { mindB: T; maxdB: T };
export type WireSummary = Omit<TrackSummary, "globalLUFS"> & { globalLUFS: JsonNumber };
export function decodeSummary(summary: WireSummary): TrackSummary {
  return { ...summary, globalLUFS: jsonNumberToNumber(summary.globalLUFS) };
}
export function decodeBounds(bounds: AnalysisBounds<JsonNumber>): AnalysisBounds {
  return { mindB: jsonNumberToNumber(bounds.mindB), maxdB: jsonNumberToNumber(bounds.maxdB) };
}

export function trackLayout(tracks: Iterable<TrackInfo>) {
  const channelsByTrack = new Map<number, TrackChannel[]>();
  let maxTrackSec = 0,
    maxTrackHz = 0;
  for (const { trackId, numChannels, sampleRate, durationSec } of tracks) {
    maxTrackSec = Math.max(maxTrackSec, durationSec);
    maxTrackHz = Math.max(maxTrackHz, sampleRate / 2);
    channelsByTrack.set(
      trackId,
      Array.from({ length: numChannels }, (_, channelIdx) => ({ trackId, channelIdx })),
    );
  }
  return { maxTrackSec, maxTrackHz, channelsByTrack };
}
