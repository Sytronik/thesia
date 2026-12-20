import { createRequire } from "node:module";
import type { AudioTrack, UserSettings } from "@thesia/viewer/api/host";
import type { NapiOperation } from "@thesia/vscode-protocol";

export type TrackResponse = Pick<AudioTrack, "channels" | "duration" | "sampleRate">;

const napiOperationKinds = {
  add: "addTrack",
  remove: "removeTrack",
  reload: "reloadTrack",
  summary: "getTrackSummary",
  limiterGain: "getLimiterGain",
  analysisBounds: "getAnalysisBounds",
  metadata: "getMetadata",
  playbackChunk: "getPlaybackChunk",
  waveform: "getWaveform",
  spectrogram: "getSpectrogram",
} as const satisfies Record<Exclude<NapiOperation["kind"], "config">, string>;

function toNapiOperation(operation: NapiOperation, current: UserSettings) {
  if (operation.kind === "config") {
    return {
      kind: "setUserSettings" as const,
      specSetting: operation.specSetting,
      dBRange: operation.dBRange,
      commonNormalize:
        operation.commonNormalize !== current.commonNormalize
          ? operation.commonNormalize
          : undefined,
      commonGuardClipping:
        operation.commonGuardClipping !== current.commonGuardClipping
          ? operation.commonGuardClipping
          : undefined,
    };
  }
  return { ...operation, kind: napiOperationKinds[operation.kind] };
}

interface NapiSession {
  execute(operation: ReturnType<typeof toNapiOperation>): Promise<string | Buffer>;
  close(): void;
}

export function openSession(colormap: number[]) {
  // Load on the workspace extension host, including on Remote SSH.
  const addon = createRequire(__filename)("./thesia.node") as {
    NapiSession: new (colormap: Buffer) => NapiSession;
  };
  return new addon.NapiSession(Buffer.from(colormap));
}

export async function execute(
  session: NapiSession | undefined,
  operation: NapiOperation,
  current: UserSettings,
) {
  if (!session) throw new Error("The thesia session is still starting.");
  const result = await session.execute(toNapiOperation(operation, current));
  if (typeof result === "string") return JSON.parse(result) as unknown;
  return Uint8Array.from(result).buffer;
}
