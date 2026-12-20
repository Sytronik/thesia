import type { AudioRenderMetadata } from "../api/host";
import type { SpectrogramTile, WaveformTile } from "../api/tiles";

type LoadTile = () => Promise<boolean>;

export class TileQueue {
  readonly #pending = new Set<string>();
  readonly #queued = new Map<string, LoadTile>();

  clear() {
    // A viewport change discards queued requests, but active loads retain their slots.
    this.#queued.clear();
  }

  enqueue(key: string, load: LoadTile, limit: number | undefined, onCached: (key: string) => void) {
    if (this.#pending.has(key)) return;
    this.#queued.set(key, load);
    this.#drain(limit ?? Infinity, onCached);
  }

  #drain(limit: number, onCached: (key: string) => void) {
    for (const [key, load] of this.#queued) {
      if (this.#pending.size >= limit) break;
      this.#queued.delete(key);
      this.#pending.add(key);
      void load()
        .then((cached) => {
          if (cached) onCached(key);
        })
        .catch((error) => console.error("Failed to fetch audio tile", key, error))
        .finally(() => {
          this.#pending.delete(key);
          this.#drain(limit, onCached);
        });
    }
  }
}

export function acceptTile<T extends WaveformTile | SpectrogramTile>(
  tile: T | null,
  requestRevision: number,
  activeRevision: number,
  revision: number,
  metadataRevision: number | undefined,
): tile is T {
  if (
    !tile ||
    requestRevision !== activeRevision ||
    tile.revision !== revision ||
    metadataRevision !== revision
  )
    return false;
  return !("width" in tile) || (tile.width !== 0 && tile.height !== 0);
}

export function hasMissingSpectrogram(
  rows: { idChStr: string }[],
  metadata: Map<string, AudioRenderMetadata>,
) {
  return rows.some(({ idChStr }) => {
    const entry = metadata.get(idChStr);
    return !entry || entry.spectrogramWidth === 0 || entry.spectrogramHeight === 0;
  });
}
