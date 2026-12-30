import { MAX_TILE_REQUESTS } from "@thesia/vscode-protocol";
import { performance } from "node:perf_hooks";

export class RequestScheduler {
  #mutationBarrier = Promise.resolve();
  #audioMutationBarrier = this.#mutationBarrier;
  #numPendingMutations = 0;
  readonly #activeTiles = new Set<Promise<unknown>>();

  constructor(
    readonly isClosed: () => boolean,
    readonly publish: () => void,
  ) {}

  get busy() {
    return this.#numPendingMutations > 0;
  }

  barrier(audioOnly = false) {
    return audioOnly ? this.#audioMutationBarrier : this.#mutationBarrier;
  }

  enqueue<Result>(work: () => Promise<Result>, affectsAudio = true) {
    if (++this.#numPendingMutations === 1) this.publish();
    const task = this.#mutationBarrier
      .then(async () => {
        if (!this.isClosed()) return work();
      })
      .finally(() => {
        if (--this.#numPendingMutations === 0) this.publish();
      });
    this.#mutationBarrier = task.then(
      () => {},
      () => {},
    );
    // Spectrogram updates and playback both take a shared read lock on the tracks.
    if (affectsAudio) this.#audioMutationBarrier = this.#mutationBarrier;
    return task;
  }

  async tile<T>(run: (start: number) => Promise<T>) {
    while (this.#activeTiles.size >= MAX_TILE_REQUESTS) {
      await Promise.race([...this.#activeTiles].map((work) => work.catch(() => {})));
    }
    const start = performance.now();
    const work = this.#mutationBarrier.then(() => run(start));

    this.#activeTiles.add(work);
    try {
      return await work;
    } finally {
      this.#activeTiles.delete(work);
    }
  }
}
