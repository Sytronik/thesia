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
  sampleCount: number;
  trackSec: number;
  isClipped: boolean;
  spectrogramWidth: number;
  spectrogramHeight: number;
  waveformTileBins: number;
  spectrogramTileSize: number;
};

export interface TileHost {
  getAudioRenderMetadata(idChannel: string): Promise<AudioRenderMetadata | null>;
  getWaveformTile(
    idChannel: string,
    level: number,
    tileIndex: number,
  ): Promise<WaveformTile | null>;
  getSpectrogramTile(
    idChannel: string,
    levelX: number,
    levelY: number,
    tileX: number,
    tileY: number,
  ): Promise<SpectrogramTile | null>;
  showAxisContextMenu?(kind: AxisKind, id: number): Promise<void>;
  getLimiterGainSeq?(id: number): Promise<Float32Array | null>;
  maxConcurrentTiles?: number;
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

export interface AudioTrack {
  id: number;
  audioRevision: number;
  name: string;
  source: string;
  displayName?: string;
  /** Zero reserves a saved track row until its audio can be loaded. */
  channels: number;
  duration: number;
  sampleRate: number;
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
  dBRange: number;
  commonGuardClipping: GuardClippingMode;
  commonNormalize: NormalizeTarget;
}

export interface ViewerHost<Source, AddResult = void, Config = UserSettings> extends TileHost {
  addTracks(sources: Source[]): Promise<AddResult>;
  removeTracks(ids: number[]): Promise<void>;
  updateUserSettings(config: Config): Promise<void>;
}

export interface TrackSummary {
  format: string;
  bitDepth: string;
  bitrate: string;
  loudness: number | null;
  clipping: [number, string][];
}
