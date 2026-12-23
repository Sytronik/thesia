import { createRequire } from "node:module";
import type { NapiOperation, AddonResponses } from "@thesia/vscode-protocol";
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

export async function execute<R extends NapiOperation>(
  session: NapiSession | undefined,
  operation: R,
): Promise<AddonResponses[R["kind"]]> {
  if (!session) throw new Error("The thesia session is still starting.");
  const result = await session.execute(operation);
  return (
    typeof result === "string" ? JSON.parse(result) : Uint8Array.from(result).buffer
  ) as AddonResponses[R["kind"]];
}
