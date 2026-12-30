import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";

const directory = resolve("dist/webgl");
mkdirSync(directory, { recursive: true });
const require = createRequire(import.meta.url);
const { NapiSession } = require(resolve("apps/vscode/dist/thesia.node"));
// A grayscale palette lets us distinguish uploaded audio pixels from the blue waveform.
const palette = Array.from({ length: 256 }, (_, i) => [i, i, i, 255]).flat();
const session = new NapiSession(Buffer.from(palette));
const channel = { trackId: 0, channelIdx: 0 };
await session.execute({ kind: "addTrack", trackId: 0, path: resolve("samples/sample_48k.wav") });
const [metadata] = JSON.parse(
  await session.execute({ kind: "getAudioRenderMetadata", channels: [channel] }),
);
const waveform = await session.execute({
  kind: "getWaveformTile",
  ...channel,
  level: 12,
  tileIdx: 0,
});
const spectrogram = await session.execute({
  kind: "getSpectrogramTile",
  ...channel,
  levelX: 3,
  levelY: 1,
  tileXIdx: 0,
  tileYIdx: 0,
});

writeFileSync(directory + "/wave.bin", waveform);
writeFileSync(directory + "/spec.bin", spectrogram);
writeFileSync(directory + "/metadata.json", JSON.stringify(metadata));
await build({
  entryPoints: ["tests/ui/webgl/render.mjs"],
  outfile: directory + "/render.js",
  bundle: true,
  define: { "import.meta.url": "document.baseURI" },
  loader: { ".bin": "binary", ".wasm": "binary" },
});
writeFileSync(directory + "/index.html", '<body><script src="render.js"></script></body>');
execFileSync("swift", ["tests/ui/webgl/WebGL.swift", directory], { stdio: "inherit" });
