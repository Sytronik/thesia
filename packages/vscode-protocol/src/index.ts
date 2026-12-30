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
  | { kind: "getPlaybackChunk"; trackId: number; startFrameIdx: number }
  | { kind: "getAudioRenderMetadata"; channels: TrackChannel[] }
  | { kind: "addTrack"; trackId: number; path: string }
  | { kind: "getLimiterGainEnvelope"; trackId: number }
  | { kind: "getTrackSummary"; trackId: number }
  | { kind: "reloadTracks"; trackIds: number[] }
  | { kind: "removeTracks"; trackIds: number[] }
  | ({ kind: "updateUserSettings" } & Omit<UserSettingsPatch, "blend">);

export type Request =
  | { kind: "getSnapshot" }
  | { kind: "ready"; colormap: number[] }
  | { kind: "viewerError"; message: string }
  | { kind: "importUris"; uris: string[] }
  | { kind: "pickFiles" }
  | { kind: "ignoreReloadError"; trackId: number }
  | { kind: "confirmUpload"; numFiles: number }
  | { kind: "uploadStart"; upload: string; name: string; size: number }
  | { kind: "uploadChunk"; upload: string; base64: string }
  | { kind: "uploadFinish" | "uploadCancel"; upload: string }
  | { kind: "firstRender"; milliseconds: number }
  | { kind: "tileTiming"; numRoundTrips: number; milliseconds: number }
  | { kind: "position"; position: TimelinePosition }
  | ({ kind: "updateUserSettings" } & UserSettingsPatch)
  | Exclude<NapiOperation, { kind: "addTrack" | "updateUserSettings" }>;

export type WebviewMessage = { client: string; requestId: number; request: Request };

export interface Snapshot {
  sessionId: string;
  stateRevision: number;
  tracks: AudioTrack[];
  reloadErrors: Record<number, string>;
  position: TimelinePosition | undefined;
  userSettings: UserSettings;
  revision: number;
  analysisRevision: number;
  analysisBounds?: AnalysisBounds<JsonNumber>;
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
  | { client: string; selectTrack: number }
  | { client: string; snapshot: Snapshot }
  | { client: string; delta: StateDelta }
  | { client: string; errors: ImportError[] };

type TrackResponse = import("@thesia/viewer/api/host").TrackListChange<JsonNumber>;
export interface AddonResponses {
  getAudioRenderMetadata: (AudioRenderMetadata | null)[];
  getWaveformTile: ArrayBuffer;
  getSpectrogramTile: ArrayBuffer;
  getPlaybackChunk: ArrayBuffer;
  getTrackSummary: WireSummary | null;
  getLimiterGainEnvelope: number[] | null;
  addTrack: TrackResponse;
  reloadTracks: TrackResponse;
  removeTracks: TrackResponse;
  updateUserSettings: {
    settings: Omit<UserSettings, "blend">;
    analysisBounds: AnalysisBounds<JsonNumber>;
  };
}
export type Responses = {
  [K in Request["kind"]]: K extends "updateUserSettings"
    ? UserSettings
    : K extends "reloadTracks" | "removeTracks"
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

export interface StateDelta {
  stateRevision: number;
  revision?: number;
  analysisRevision?: number;
  analysisBounds?: AnalysisBounds<JsonNumber>;
  tracks?: AudioTrack[];
  removedIds?: number[];
  reloadErrors?: Record<number, string | null>;
  settings?: UserSettingsPatch;
  busy?: boolean;
}

// A missing revision invalidates the stream until a full snapshot arrives.
export class PanelState {
  current?: Snapshot;
  #waiting = false;
  receive(
    message: { snapshot: Snapshot } | { delta: StateDelta },
    resync: () => void,
  ): Snapshot | undefined {
    const current = this.current;
    if ("snapshot" in message) {
      if (current && message.snapshot.stateRevision < current.stateRevision) return;
      this.#waiting = false;
      return (this.current = message.snapshot);
    }
    const delta = message.delta;
    if (this.#waiting || (current && delta.stateRevision <= current.stateRevision)) return;
    if (!current || delta.stateRevision !== current.stateRevision + 1) {
      this.#waiting = true;
      resync();
      return;
    }
    let tracks = current.tracks;
    if (delta.tracks || delta.removedIds) {
      const byId = new Map(tracks.map((track) => [track.trackId, track]));
      for (const id of delta.removedIds ?? []) byId.delete(id);
      for (const track of delta.tracks ?? []) byId.set(track.trackId, track);
      tracks = [...byId.values()];
    }
    let reloadErrors = current.reloadErrors;
    if (delta.reloadErrors) {
      reloadErrors = { ...reloadErrors };
      for (const [id, value] of Object.entries(delta.reloadErrors)) {
        if (value === null) delete reloadErrors[Number(id)];
        else reloadErrors[Number(id)] = value;
      }
    }
    const settings = current.userSettings;
    return (this.current = {
      ...current,
      tracks,
      reloadErrors,
      stateRevision: delta.stateRevision,
      revision: delta.revision ?? current.revision,
      analysisBounds: delta.analysisBounds ?? current.analysisBounds,
      analysisRevision: delta.analysisRevision ?? current.analysisRevision,
      busy: delta.busy ?? current.busy,
      userSettings: delta.settings
        ? {
            ...settings,
            ...delta.settings,
            specSetting: delta.settings.specSetting
              ? { ...settings.specSetting, ...delta.settings.specSetting }
              : settings.specSetting,
          }
        : settings,
    });
  }
}
