import { createRequire } from "node:module";
import type { AudioTrack } from "@thesia/viewer/api/host";
import type { NapiOperation } from "@thesia/vscode-protocol";

export type TrackResponse = Pick<AudioTrack, "channels" | "duration" | "sampleRate">;

interface NapiSession {
  execute(operation: NapiOperation): Promise<string | Buffer>;
  close(): void;
}

export function openSession(colormap: number[]) {
  // Load on the workspace extension host, including on Remote SSH.
  const addon = createRequire(__filename)("./thesia.node") as {
    NapiSession: new (colormap: Buffer) => NapiSession;
  };
  return new addon.NapiSession(Buffer.from(colormap));
}

export async function execute(session: NapiSession | undefined, operation: NapiOperation) {
  if (!session) throw new Error("The thesia session is still starting.");
  const result = await session.execute(operation);
  if (typeof result === "string") return JSON.parse(result) as unknown;
  return Uint8Array.from(result).buffer;
}
