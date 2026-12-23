import { MAX_TILE_REQUESTS } from "@thesia/vscode-protocol";
import { performance } from "node:perf_hooks";

export class RequestScheduler {
  #mutations = Promise.resolve();
  #audioMutations = this.#mutations;
  #pendingMutations = 0;
  readonly #activeTiles = new Set<Promise<unknown>>();

  constructor(
    readonly isClosed: () => boolean,
    readonly publish: () => void,
  ) {}

  get busy() {
    return this.#pendingMutations > 0;
  }

  barrier(audioOnly = false) {
    return audioOnly ? this.#audioMutations : this.#mutations;
  }

  enqueue<Result>(work: () => Promise<Result>, affectsAudio = true) {
    if (++this.#pendingMutations === 1) this.publish();
    const task = this.#mutations
      .then(async () => {
        if (!this.isClosed()) return work();
      })
      .finally(() => {
        if (--this.#pendingMutations === 0) this.publish();
      });
    this.#mutations = task.then(
      () => {},
      () => {},
    );
    // Spectrogram updates and playback both take a shared read lock on the tracks.
    if (affectsAudio) this.#audioMutations = this.#mutations;
    return task;
  }

  async tile<T>(run: (start: number) => Promise<T>) {
    while (this.#activeTiles.size >= MAX_TILE_REQUESTS) {
      await Promise.race([...this.#activeTiles].map((work) => work.catch(() => {})));
    }
    const start = performance.now();
    const work = this.#mutations.then(() => run(start));

    this.#activeTiles.add(work);
    try {
      return await work;
    } finally {
      this.#activeTiles.delete(work);
    }
  }
}
