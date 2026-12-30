import type { AudioRenderMetadata, TileHost, TrackChannel, TrackInfo } from "../api/host";

export type MetadataMap = Map<string, AudioRenderMetadata>;
export const channelKey = ({ trackId, channelIdx }: TrackChannel) => trackId + "_" + channelIdx;
type Entry = {
  audioRevision: number;
  analysisRevision: number;
  value: Promise<AudioRenderMetadata | null>;
};

// Both viewports consume the same map. Keep pending reads across incremental imports.
export class RenderMetadata {
  readonly #entries = new Map<string, Entry>();
  async read(host: TileHost, tracks: ReadonlyMap<number, TrackInfo>, analysisRevision: number) {
    const missing: TrackChannel[] = [];
    const active = new Map<string, Entry>();
    // Issue one request after collecting all the misses in this synchronous pass.
    const batch = Promise.resolve()
      .then(() => (missing.length ? host.getAudioRenderMetadata(missing) : null))
      .catch((error) => {
        console.error("Failed to fetch render metadata", error);
        return null;
      });
    for (const { trackId, numChannels, audioRevision } of tracks.values()) {
      for (let channelIdx = 0; channelIdx < numChannels; channelIdx++) {
        const source = { trackId, channelIdx };
        const key = channelKey(source);
        let entry = this.#entries.get(key);
        if (
          !entry ||
          entry.audioRevision !== audioRevision ||
          entry.analysisRevision !== analysisRevision
        ) {
          const metadataIdx = missing.push(source) - 1;
          entry = {
            audioRevision,
            analysisRevision,
            value: batch.then((values) => values?.[metadataIdx] ?? null),
          };
          this.#entries.set(key, entry);
        }
        active.set(key, entry);
      }
    }
    for (const key of this.#entries.keys()) if (!active.has(key)) this.#entries.delete(key);

    const results = await Promise.all(
      [...active].map(async ([key, entry]) => [key, entry, await entry.value] as const),
    );
    const values: MetadataMap = new Map();
    for (const [key, entry, value] of results) {
      if (entry !== this.#entries.get(key)) continue;
      if (value) values.set(key, value);
      if (!value?.spectrogramWidth || !value.spectrogramHeight) this.#entries.delete(key);
    }
    return values;
  }
}

export type MetadataResult = {
  tracks: ReadonlyMap<number, TrackInfo>;
  analysisRevision: number;
  metadata: MetadataMap;
};

export function metadataForRender(
  result: MetadataResult | undefined,
  tracks: ReadonlyMap<number, TrackInfo>,
  analysisRevision: number,
): MetadataMap {
  if (!result) return new Map();
  const sameAnalysis = result.analysisRevision === analysisRevision;
  if (sameAnalysis && result.tracks === tracks) return result.metadata;

  const safe: MetadataMap = new Map();
  for (const [trackId, track] of tracks) {
    if (track.audioRevision !== result.tracks.get(trackId)?.audioRevision) continue;
    for (let channelIdx = 0; channelIdx < track.numChannels; channelIdx++) {
      const key = channelKey({ trackId, channelIdx });
      const value = result.metadata.get(key);
      if (!value) continue;
      // Zero dimensions skip drawing. An invalid revision rejects old in-flight tiles.
      safe.set(
        key,
        sameAnalysis
          ? value
          : {
              ...value,
              spectrogramRevision: -1,
              spectrogramWidth: 0,
              spectrogramHeight: 0,
            },
      );
    }
  }
  return safe;
}

export function staleChannels(previous: MetadataMap, next: MetadataMap) {
  const waveform = new Set<string>();
  const spectrogram = new Set<string>();
  for (const [key, old] of previous) {
    const current = next.get(key);
    if (current?.waveformRevision !== old.waveformRevision) waveform.add(key);
    if (current?.spectrogramRevision !== old.spectrogramRevision) spectrogram.add(key);
  }
  return { waveform, spectrogram };
}
