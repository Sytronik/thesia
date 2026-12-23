import type {
  UserSettingsPatch,
  UserSettings,
  AudioTrack,
  TimelinePosition,
} from "@thesia/viewer/api/host";

export const UPLOAD_CHUNK_BYTES = 256 * 1024;
export const MAX_TILE_REQUESTS = 4;

import type {
  TrackChannel,
  AudioRenderMetadata,
  WaveformTileRequest,
  SpectrogramTileRequest,
  AnalysisBounds,
  JsonNumber,
  WireSummary,
} from "@thesia/viewer/api/host";
export type TileOperation =
  | ({ kind: "getWaveformTile" } & WaveformTileRequest)
  | ({ kind: "getSpectrogramTile" } & SpectrogramTileRequest);

export type NapiOperation =
  | TileOperation
  | { kind: "getPlaybackChunk"; trackId: number; startFrame: number }
  | { kind: "getAudioRenderMetadata"; channels: TrackChannel[] }
  | { kind: "addTrack"; trackId: number; path: string }
  | { kind: "getAnalysisBounds" }
  | { kind: "getLimiterGainEnvelope"; trackId: number }
  | { kind: "getTrackSummary"; trackId: number }
  | { kind: "reloadTrack"; trackId: number }
  | { kind: "removeTrack"; trackId: number }
  | ({ kind: "updateUserSettings" } & Omit<UserSettingsPatch, "blend">);

export type Request =
  | { kind: "ready"; colormap: number[] }
  | { kind: "viewerError"; message: string }
  | { kind: "importUris"; uris: string[] }
  | { kind: "pickFiles" }
  | { kind: "ignoreReloadError"; trackId: number }
  | { kind: "confirmUpload"; count: number }
  | { kind: "uploadStart"; upload: string; name: string; size: number }
  | { kind: "uploadChunk"; upload: string; base64: string }
  | { kind: "uploadFinish" | "uploadCancel"; upload: string }
  | { kind: "firstRender"; milliseconds: number }
  | { kind: "tileTiming"; count: number; milliseconds: number }
  | { kind: "position"; position: TimelinePosition }
  | ({ kind: "updateUserSettings" } & UserSettingsPatch)
  | Exclude<NapiOperation, { kind: "addTrack" | "updateUserSettings" }>;

export type WebviewMessage = { client: string; requestId: number; request: Request };

export interface Snapshot {
  tracks: AudioTrack[];
  reloadErrors: Record<number, string>;
  position: TimelinePosition | undefined;
  userSettings: UserSettings;
  revision: number;
  analysisRevision: number;
  isRemote: boolean;
  busy: boolean;
}

export type ImportError = { source: string; message: string };

export const VIEWER_ACTIONS = [
  "togglePlay",
  "rewind",
  "fastForward",
  "rewindBig",
  "fastForwardBig",
  "rewindToFront",
  "selectAll",
  "removeSelected",
  "reloadSelected",
  "fitTimeline",
  "moveUp",
  "moveDown",
  "resetAmpRange",
  "resetHzRange",
  "editAmpRange",
  "editUpperHz",
  "editLowerHz",
  "freqZoomIn",
  "freqZoomOut",
  "timeZoomIn",
  "timeZoomOut",
] as const;
export type ViewerAction = (typeof VIEWER_ACTIONS)[number];

export type HostMessage =
  | { client: string; requestId: number; value: unknown }
  | { client: string; requestId: number; error: string }
  | { client: string; action: ViewerAction }
  | { client: string; snapshot: Snapshot }
  | { client: string; errors: ImportError[] };

type TrackResponse = import("@thesia/viewer/api/host").TrackListChange<JsonNumber>;
export interface AddonResponses {
  getAudioRenderMetadata: (AudioRenderMetadata | null)[];
  getWaveformTile: ArrayBuffer;
  getSpectrogramTile: ArrayBuffer;
  getPlaybackChunk: ArrayBuffer;
  getAnalysisBounds: AnalysisBounds<JsonNumber>;
  getTrackSummary: WireSummary | null;
  getLimiterGainEnvelope: number[] | null;
  addTrack: TrackResponse;
  reloadTrack: TrackResponse;
  removeTrack: TrackResponse;
  updateUserSettings: Omit<UserSettings, "blend">;
}
export type Responses = {
  [K in Request["kind"]]: K extends "updateUserSettings"
    ? UserSettings
    : K extends "reloadTrack" | "removeTrack"
      ? void
      : K extends keyof AddonResponses
        ? AddonResponses[K] | null
        : K extends "importUris"
          ? number[] | undefined
          : K extends "uploadFinish"
            ? number | undefined
            : K extends "confirmUpload"
              ? boolean
              : void;
};
export type Send = <R extends Request>(request: R) => Promise<Responses[R["kind"]]>;
