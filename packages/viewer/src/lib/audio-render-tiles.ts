import { BufferImageSource, Texture } from "pixi.js";

import type { SpectrogramTile, WaveformTile } from "../api/tiles";

type TextureCacheEntry = {
  texture: Texture;
  originX: number;
  originY: number;
  numBytes: number;
  numSourceBytes: number;
  touched: number;
};

type ReleasableTextureSource = Texture["source"] & {
  resource: unknown | null;
  _gpuData?: Record<string, unknown>;
};

type WaveformCacheEntry = {
  tile: WaveformTile;
  numBytes: number;
  touched: number;
};

export class WaveformTileCache {
  private entries = new Map<string, WaveformCacheEntry>();
  private touched = 0;
  private _numBytes = 0;

  constructor(private readonly numBudgetBytes: number) {}

  get(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    entry.touched = ++this.touched;
    return entry.tile;
  }

  set(key: string, tile: WaveformTile) {
    if (this.entries.has(key)) return;
    const numBytes = tile.min.byteLength + tile.max.byteLength + tile.representative.byteLength;
    this.entries.set(key, { tile, numBytes, touched: ++this.touched });
    this._numBytes += numBytes;
    this.evict();
  }

  invalidate(channels: Set<string>) {
    for (const [key, entry] of this.entries) {
      if (!channels.has(key.split(":", 3)[1])) continue;
      this._numBytes -= entry.numBytes;

      this.entries.delete(key);
    }
  }

  clear() {
    this.entries.clear();
    this._numBytes = 0;
  }

  private evict() {
    while (this._numBytes > this.numBudgetBytes) {
      const oldest = [...this.entries.entries()].reduce((a, b) =>
        a[1].touched <= b[1].touched ? a : b,
      );
      this._numBytes -= oldest[1].numBytes;
      this.entries.delete(oldest[0]);
    }
  }
}

export class GpuTextureCache {
  private entries = new Map<string, TextureCacheEntry>();
  private retiredTextures = new Set<Texture>();
  private touched = 0;
  private _numBytes = 0;
  private _numSourceBytes = 0;

  constructor(private readonly numBudgetBytes: number) {}

  get numBytes() {
    return this._numBytes;
  }

  get(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    entry.touched = ++this.touched;
    return entry;
  }

  set(key: string, tile: SpectrogramTile) {
    const previous = this.entries.get(key);
    if (previous) {
      previous.touched = ++this.touched;
      return previous;
    }
    const source = new BufferImageSource({
      resource: tile.rgba,
      width: tile.width,
      height: tile.height,
      format: "rgba8unorm",
      scaleMode: "linear",
      alphaMode: "no-premultiply-alpha",
      autoGarbageCollect: false,
    });
    const texture = new Texture({ source });
    const numBytes = tile.rgba.byteLength;
    const entry = {
      texture,
      originX: tile.originX,
      originY: tile.originY,
      numBytes,
      numSourceBytes: numBytes,
      touched: ++this.touched,
    };
    this.entries.set(key, entry);
    this._numBytes += numBytes;
    this._numSourceBytes += numBytes;
    this.evict();
    return entry;
  }

  invalidate(channels: Set<string>) {
    for (const [key, entry] of this.entries) {
      if (!channels.has(key.split(":", 3)[1])) continue;
      this._numBytes -= entry.numBytes;
      this._numSourceBytes -= entry.numSourceBytes;
      this.retiredTextures.add(entry.texture);
      this.entries.delete(key);
    }
  }

  clear() {
    this.entries.forEach(({ texture }) => this.retiredTextures.add(texture));
    this.entries.clear();
    this._numBytes = 0;
    this._numSourceBytes = 0;
  }

  destroyRetired() {
    this.retiredTextures.forEach((texture) => texture.destroy(true));
    this.retiredTextures.clear();
  }

  releaseUploadedResources() {
    this.entries.forEach((entry) => {
      if (entry.numSourceBytes === 0) return;
      const source = entry.texture.source as ReleasableTextureSource;
      const hasGpuUpload = source._gpuData && Object.keys(source._gpuData).length > 0;
      if (!hasGpuUpload || !source.resource) return;
      source.resource = null;
      this._numSourceBytes -= entry.numSourceBytes;
      entry.numSourceBytes = 0;
    });
    if (this._numSourceBytes < 0) this._numSourceBytes = 0;
  }

  private evict() {
    while (this._numBytes > this.numBudgetBytes) {
      const oldest = [...this.entries.entries()].reduce((a, b) =>
        a[1].touched <= b[1].touched ? a : b,
      );
      this.retiredTextures.add(oldest[1].texture);
      this._numBytes -= oldest[1].numBytes;
      this._numSourceBytes -= oldest[1].numSourceBytes;
      this.entries.delete(oldest[0]);
    }
    if (this._numSourceBytes < 0) this._numSourceBytes = 0;
  }
}
