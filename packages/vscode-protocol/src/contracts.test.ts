import type { Send } from "./index";
import type { execute } from "../../../apps/vscode/src/addon";
declare const send: Send;
declare const run: typeof execute;
// @ts-expect-error A tile index is required.
void send({ kind: "getWaveformTile", trackId: 0, channelIdx: 0, level: 1 });
// @ts-expect-error Metadata is not a binary tile.
const tile: Promise<ArrayBuffer | null> = send({
  kind: "getAudioRenderMetadata",
  channels: [{ trackId: 0, channelIdx: 0 }],
});
// @ts-expect-error Callers cannot select an unrelated response type.
void send<string>({ kind: "getSnapshot" });
// @ts-expect-error Only the extension host resolves paths.
void send({ kind: "addTrack", trackId: 1, path: "file" });
// @ts-expect-error Binary data is not a number.
const result: Promise<number> = run(undefined, {
  kind: "getPlaybackChunk",
  trackId: 0,
  startFrameIdx: 0,
});
void tile;
void result;
