import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const { NapiSession } = require(resolve(process.argv[2] ?? "apps/vscode/dist/thesia.node"));
const source = resolve("samples/sample_48k.wav");
const palette = Buffer.from([0, 0, 0, 255, 255, 255, 255, 255]);
const session = new NapiSession(palette);
try {
  const result = JSON.parse(await session.execute({ kind: "addTrack", id: 0, path: source }));
  assert.equal(result.sampleRate, 48000);
  assert.ok(result.duration > 0);
  await assert.rejects(
    session.execute({ kind: "addTrack", id: 1, path: resolve("samples/invalid_audio.wav") }),
  );

  const metadata = JSON.parse(await session.execute({ kind: "getMetadata", id: 0, channel: 0 }));
  const waveform = await session.execute({
    kind: "getWaveform",
    id: 0,
    channel: 0,
    level: 0,
    tileIndex: 0,
  });
  const spectrogram = await session.execute({
    kind: "getSpectrogram",
    id: 0,
    channel: 0,
    levelX: 0,
    levelY: 0,
    tileX: 0,
    tileY: 0,
  });
  assert.equal(Number(waveform.readBigUInt64LE()), metadata.waveformRevision);
  assert.equal(Number(spectrogram.readBigUInt64LE()), metadata.spectrogramRevision);
  assert.equal(waveform.length, 24 + waveform.readUInt32LE(8) * 12);
  assert.equal(
    spectrogram.length,
    40 + spectrogram.readUInt32LE(8) * spectrogram.readUInt32LE(12) * 4,
  );

  await session.execute({
    kind: "setAnalysisConfig",
    specSetting: { winMillisec: 40, tOverlap: 4, fOverlap: 1, freqScale: "Linear" },
    dBRange: 80,
  });
  const updated = JSON.parse(await session.execute({ kind: "getMetadata", id: 0, channel: 0 }));
  assert.equal(updated.waveformRevision, metadata.waveformRevision);
  assert.ok(updated.spectrogramRevision > metadata.spectrogramRevision);

  const other = new NapiSession(palette);
  try {
    assert.equal(JSON.parse(await other.execute({ kind: "getMetadata", id: 0, channel: 0 })), null);
  } finally {
    other.close();
  }
  await session.execute({ kind: "removeTrack", id: 0 });
  assert.equal(JSON.parse(await session.execute({ kind: "getMetadata", id: 0, channel: 0 })), null);
} finally {
  session.close();
}
assert.throws(() => session.execute({ kind: "getMetadata", id: 0, channel: 0 }), /closed/i);
