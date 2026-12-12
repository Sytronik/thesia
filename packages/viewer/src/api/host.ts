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
  getWaveformTile(idChannel: string, level: number, tileIndex: number): Promise<WaveformTile>;
  getSpectrogramTile(
    idChannel: string,
    levelX: number,
    levelY: number,
    tileX: number,
    tileY: number,
  ): Promise<SpectrogramTile>;
  showAxisContextMenu?(kind: AxisKind, id: number): Promise<void>;
  maxConcurrentTiles?: number;
}

export interface TimelinePosition {
  startSec: number;
  zoom: number;
  scrollTop: number;
}

export interface AudioTrack {
  id: number;
  name: string;
  source: string;
  channels: number;
  duration: number;
  sampleRate: number;
}

export interface AnalysisConfig {
  specSetting: SpecSetting;
  dBRange: number;
}

export interface ViewerHost<Source, AddResult = void, Config = AnalysisConfig> extends TileHost {
  addTracks(sources: Source[]): Promise<AddResult>;
  removeTracks(ids: number[]): Promise<void>;
  updateConfig(config: Config): Promise<void>;
}
