import type { WebviewState } from "./workspaceSession";
import type { WebviewMessage, HostMessage, Request, Responses } from "@thesia/vscode-protocol";

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewMessage): void;
  getState(): WebviewState | undefined;
  setState(state: WebviewState): void;
};

// Keep the API and in-flight requests alive across React Fast Refresh updates.
export const vscode = acquireVsCodeApi();
export const client = crypto.randomUUID();
export const startedAt = performance.now();
let requestId = 0;
export const nextRequestId = () => ++requestId;

const pending = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    tileStarted?: number;
  }
>();
let numRoundTrips = 0;
let roundTripMs = 0;

export function send<R extends Request>(request: R): Promise<Responses[R["kind"]]> {
  const id = nextRequestId();
  return new Promise((resolve, reject) => {
    pending.set(id, {
      resolve: (value) => resolve(value as Responses[R["kind"]]),
      reject,
      tileStarted:
        request.kind === "getWaveformTile" || request.kind === "getSpectrogramTile"
          ? performance.now()
          : undefined,
    });
    vscode.postMessage({ client, requestId: id, request });
  });
}

export function receiveResponse(
  message: Extract<HostMessage, { requestId: number }>,
  report: (error: unknown) => void,
) {
  const entry = pending.get(message.requestId);
  pending.delete(message.requestId);
  if ("error" in message) entry?.reject(new Error(message.error));
  else {
    if (entry?.tileStarted !== undefined) {
      numRoundTrips += 1;
      roundTripMs += performance.now() - entry.tileStarted;
      if (numRoundTrips % 16 === 0) {
        void send({ kind: "tileTiming", numRoundTrips, milliseconds: roundTripMs }).catch(report);
      }
    }
    entry?.resolve(message.value);
  }
}
