const WAVEFORM_HEADER_BYTES = 24;
const SPECTROGRAM_HEADER_BYTES = 40;

export type WaveformTile = {
  revision: number;
  numBins: number;
  samplesPerBin: number;
  tileIdx: number;
  min: Float32Array;
  max: Float32Array;
  representative: Float32Array;
};

export type SpectrogramTile = {
  revision: number;
  width: number;
  height: number;
  levelX: number;
  levelY: number;
  tileXIdx: number;
  tileYIdx: number;
  originX: number;
  originY: number;
  rgba: Uint8Array;
};

const asArrayBuffer = (value: ArrayBuffer | Uint8Array) => {
  if (value instanceof ArrayBuffer) return value;
  return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
};

export function decodeWaveformTile(value: ArrayBuffer | Uint8Array): WaveformTile {
  const buffer = asArrayBuffer(value);
  const view = new DataView(buffer);
  const revision = Number(view.getBigUint64(0, true));
  const numBins = view.getUint32(8, true);
  const samplesPerBin = view.getUint32(12, true);
  const tileIdx = view.getUint32(16, true);
  const min = new Float32Array(numBins);
  const max = new Float32Array(numBins);
  const representative = new Float32Array(numBins);
  for (let binIdx = 0; binIdx < numBins; binIdx += 1) {
    const offset = WAVEFORM_HEADER_BYTES + binIdx * 12;
    min[binIdx] = view.getFloat32(offset, true);
    max[binIdx] = view.getFloat32(offset + 4, true);
    representative[binIdx] = view.getFloat32(offset + 8, true);
  }
  return { revision, numBins, samplesPerBin, tileIdx, min, max, representative };
}

export function decodeSpectrogramTile(value: ArrayBuffer | Uint8Array): SpectrogramTile {
  const buffer = asArrayBuffer(value);
  const view = new DataView(buffer);
  return {
    revision: Number(view.getBigUint64(0, true)),
    width: view.getUint32(8, true),
    height: view.getUint32(12, true),
    levelX: view.getUint32(16, true),
    levelY: view.getUint32(20, true),
    tileXIdx: view.getUint32(24, true),
    tileYIdx: view.getUint32(28, true),
    originX: view.getUint32(32, true),
    originY: view.getUint32(36, true),
    rgba: new Uint8Array(buffer, SPECTROGRAM_HEADER_BYTES),
  };
}
