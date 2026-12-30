import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const { NapiSession } = require(resolve(process.argv[2] ?? "apps/vscode/dist/thesia.node"));
const source = resolve("samples/sample_48k.wav");
const palette = Buffer.from([0, 0, 0, 255, 255, 255, 255, 255]);
const session = new NapiSession(palette);
const directory = mkdtempSync(join(tmpdir(), "thesia-addon-smoke-"));
const metadataFor = async (host, trackId) =>
  JSON.parse(
    await host.execute({ kind: "getAudioRenderMetadata", channels: [{ trackId, channelIdx: 0 }] }),
  )[0];
try {
  const result = JSON.parse(await session.execute({ kind: "addTrack", trackId: 0, path: source }))
    .added[0];
  assert.deepEqual(Object.keys(result).sort(), [
    "audioRevision",
    "durationSec",
    "numChannels",
    "sampleRate",
    "trackId",
  ]);
  assert.equal(result.numChannels, 1);
  assert.equal(result.sampleRate, 48000);
  assert.ok(result.durationSec > 0);
  await assert.rejects(
    session.execute({ kind: "addTrack", trackId: 1, path: resolve("samples/invalid_audio.wav") }),
  );

  const metadata = await metadataFor(session, 0);
  assert.ok(metadata.numSamples > 0);
  assert.ok(metadata.numWaveformTileBins > 0);
  assert.deepEqual(
    JSON.parse(
      await session.execute({
        kind: "getAudioRenderMetadata",
        channels: [
          { trackId: 0, channelIdx: 0 },
          { trackId: 0, channelIdx: 3 },
        ],
      }),
    ),
    [metadata, null],
  );
  const waveform = await session.execute({
    kind: "getWaveformTile",
    trackId: 0,
    channelIdx: 0,
    level: 0,
    tileIdx: 0,
  });
  const spectrogram = await session.execute({
    kind: "getSpectrogramTile",
    trackId: 0,
    channelIdx: 0,
    levelX: 0,
    levelY: 0,
    tileXIdx: 0,
    tileYIdx: 0,
  });
  assert.equal(Number(waveform.readBigUInt64LE()), metadata.waveformRevision);
  assert.equal(Number(spectrogram.readBigUInt64LE()), metadata.spectrogramRevision);
  assert.equal(waveform.length, 24 + waveform.readUInt32LE(8) * 12);
  assert.equal(
    spectrogram.length,
    40 + spectrogram.readUInt32LE(8) * spectrogram.readUInt32LE(12) * 4,
  );

  await session.execute({
    kind: "updateUserSettings",
    specSetting: { winMillisec: 40, tOverlap: 4, fOverlap: 1, freqScale: "Linear" },
    dBRange: 80,
  });
  const updated = await metadataFor(session, 0);
  assert.equal(updated.waveformRevision, metadata.waveformRevision);
  assert.ok(updated.spectrogramRevision > metadata.spectrogramRevision);

  const reloadPath = join(directory, "reload.wav");
  copyFileSync(resolve("samples/stereo/sample_48k.wav"), reloadPath);
  const added = JSON.parse(
    await session.execute({ kind: "addTrack", trackId: 2, path: reloadPath }),
  ).added[0];
  assert.equal(added.numChannels, 2);
  const readMetadata = async () => await metadataFor(session, 2);
  const summaryFor = async (trackId) =>
    JSON.parse(await session.execute({ kind: "getTrackSummary", trackId }));
  const originalSummary = await summaryFor(2);
  const previous = await readMetadata();
  const playback = () =>
    session.execute({ kind: "getPlaybackChunk", trackId: 2, startFrameIdx: 0 });
  const first = await playback();
  assert.deepEqual(
    JSON.parse(await session.execute({ kind: "reloadTracks", trackIds: [2] })).unchangedIds,
    [2],
  );
  assert.deepEqual(await readMetadata(), previous);
  assert.deepEqual(await playback(), first);
  copyFileSync(resolve("samples/sample_24k.wav"), reloadPath);
  const reloaded = JSON.parse(await session.execute({ kind: "reloadTracks", trackIds: [2] }))
    .updated[0];
  assert.equal(reloaded.audioRevision, 1);
  assert.deepEqual(Object.keys(reloaded).sort(), Object.keys(result).sort());
  assert.ok(reloaded.durationSec > 0);
  assert.equal(reloaded.sampleRate, 24000);
  assert.equal(reloaded.numChannels, 1);
  assert.notEqual(reloaded.durationSec, added.durationSec);
  const changedSummary = await summaryFor(2);
  assert.notDeepEqual(originalSummary.globalLUFS, changedSummary.globalLUFS);
  // WAV reports its PCM encoding in the format label and omits bitrate.
  assert.match(originalSummary.format, /pcm_s24le/);
  assert.match(changedSummary.format, /pcm_s16le/);
  assert.ok(Array.isArray(changedSummary.guardClipStats));
  copyFileSync(resolve("samples/invalid_audio.wav"), reloadPath);
  for (const trackId of [2, 99])
    assert.deepEqual(
      JSON.parse(await session.execute({ kind: "reloadTracks", trackIds: [trackId] })).failedIds,
      [trackId],
    );
  const retained = await metadataFor(session, 2);
  assert.equal(retained.sampleRate, 24000);
  assert.equal(retained.durationSec, reloaded.durationSec);
  copyFileSync(resolve("samples/stereo/sample_48k.wav"), reloadPath);
  assert.deepEqual(
    JSON.parse(await session.execute({ kind: "reloadTracks", trackIds: [2] })).updated[0],
    { ...added, audioRevision: 2 },
  );

  assert.deepEqual(await summaryFor(2), originalSummary);
  const beforeNormalization = await metadataFor(session, 0);
  const audioSettings = {
    kind: "updateUserSettings",
    specSetting: { winMillisec: 40, tOverlap: 4, fOverlap: 1, freqScale: "Linear" },
    dBRange: 80,
    commonNormalize: { type: "LUFS", target: -20 },
    commonGuardClipping: "Limiter",
  };
  await session.execute(audioSettings);
  const summary = JSON.parse(await session.execute({ kind: "getTrackSummary", trackId: 0 }));
  assert.equal(typeof summary.format, "string");
  assert.ok(Math.abs(summary.globalLUFS.value - -20) < 0.5);
  const normalized = await metadataFor(session, 0);
  assert.ok(normalized.waveformRevision > beforeNormalization.waveformRevision);
  await session.execute({ ...audioSettings, dBRange: 70 });
  const effective = JSON.parse(
    await session.execute({ kind: "updateUserSettings", specSetting: { tOverlap: 4 } }),
  );
  assert.equal(effective.settings.specSetting.winMillisec, 40);
  assert.equal(effective.settings.dBRange, 70);
  assert.equal("blend" in effective.settings, false);
  const unchanged = await metadataFor(session, 0);
  await session.execute({ kind: "updateUserSettings", dBRange: 70 });
  assert.deepEqual(await metadataFor(session, 0), unchanged);
  await assert.rejects(session.execute({ kind: "updateUserSettings", dBRange: 0 }));
  assert.deepEqual(await metadataFor(session, 0), unchanged);
  const displayUpdate = await metadataFor(session, 0);
  assert.equal(displayUpdate.waveformRevision, normalized.waveformRevision);
  assert.ok(displayUpdate.spectrogramRevision > normalized.spectrogramRevision);
  const limiterGain = JSON.parse(
    await session.execute({ kind: "getLimiterGainEnvelope", trackId: 0 }),
  );
  assert.ok(limiterGain === null || limiterGain.length <= 4096);

  await session.execute({
    kind: "updateUserSettings",
    specSetting: { winMillisec: 1, tOverlap: 32, fOverlap: 1, freqScale: "Linear" },
    dBRange: 80,
  });
  const shortWindow = JSON.parse(
    await session.execute({
      kind: "addTrack",
      trackId: 3,
      path: resolve("samples/1kHz_100samples_sr8kHz.wav"),
    }),
  );
  assert.equal(shortWindow.added[0].sampleRate, 8000);
  assert.ok(shortWindow.analysisBounds.maxdB.value <= 0);

  const other = new NapiSession(palette);
  try {
    assert.equal(await metadataFor(other, 0), null);
  } finally {
    other.close();
  }
  const batch = JSON.parse(
    await session.execute({ kind: "reloadTracks", trackIds: [2, 2, 99, 0] }),
  );
  assert.deepEqual(batch.unchangedIds, [2, 0]);
  assert.deepEqual(batch.failedIds, [99]);
  assert.deepEqual(
    JSON.parse(await session.execute({ kind: "removeTracks", trackIds: [0, 2] })).removedIds,
    [0, 2],
  );
  assert.equal(await metadataFor(session, 0), null);
} finally {
  session.close();
  rmSync(directory, { recursive: true, force: true });
}
assert.throws(() => session.execute({ kind: "getAudioRenderMetadata", channels: [] }), /closed/i);
