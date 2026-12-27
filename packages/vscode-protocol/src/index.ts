import type { UserSettings, AudioTrack, TimelinePosition } from "@thesia/viewer/api/host";

export const UPLOAD_CHUNK_BYTES = 256 * 1024;
export const MAX_TILE_REQUESTS = 4;

export type TileOperation =
  | { kind: "waveform"; id: number; channel: number; level: number; tileIndex: number }
  | {
      kind: "spectrogram";
      id: number;
      channel: number;
      levelX: number;
      levelY: number;
      tileX: number;
      tileY: number;
    };

export type NapiOperation =
  | TileOperation
  | { kind: "playbackChunk"; id: number; startFrame: number }
  | { kind: "metadata"; id: number; channel: number }
  | { kind: "add"; id: number; path: string }
  | { kind: "analysisBounds" }
  | { kind: "limiterGain"; id: number }
  | { kind: "summary"; id: number }
  | { kind: "reload"; id: number }
  | { kind: "remove"; id: number }
  | ({ kind: "config" } & UserSettings);

export type UserSettingsPatch = Partial<Omit<UserSettings, "specSetting">> & {
  specSetting?: Partial<UserSettings["specSetting"]>;
};

export type Request =
  | { kind: "ready"; colormap: number[] }
  | { kind: "viewerError"; message: string }
  | { kind: "importUris"; uris: string[] }
  | { kind: "pickFiles" }
  | { kind: "ignoreReloadError"; id: number }
  | { kind: "confirmUpload"; count: number }
  | { kind: "uploadStart"; upload: string; name: string; size: number }
  | { kind: "uploadChunk"; upload: string; base64: string }
  | { kind: "uploadFinish" | "uploadCancel"; upload: string }
  | { kind: "firstRender"; milliseconds: number }
  | { kind: "tileTiming"; count: number; milliseconds: number }
  | { kind: "position"; position: TimelinePosition }
  | ({ kind: "config" } & UserSettingsPatch)
  | Exclude<NapiOperation, { kind: "add" | "config" }>;

export type WebviewMessage = { client: string; requestId: number; request: Request };

export interface Snapshot {
  tracks: AudioTrack[];
  reloadErrors: Record<number, string>;
  position: TimelinePosition | undefined;
  userSettings: UserSettings;
  revision: number;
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
