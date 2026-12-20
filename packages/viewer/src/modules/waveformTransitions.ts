import { Sprite, type Container, type Texture } from "pixi.js";

const WAVEFORM_LEVEL_CROSSFADE_MS = 200;
const equalPowerFade = (value: number) => ({
  previous: Math.cos((value * Math.PI) / 2),
  current: Math.sin((value * Math.PI) / 2),
});

type WaveformLevelState = { level: number; previousLevel: number | null; startedAt: number };
type WaveformFadeSprites = {
  previous?: Sprite;
  current?: Sprite;
  baseAlpha: number;
  startedAt: number;
};

export class WaveformTransitions {
  readonly #levels = new Map<string, WaveformLevelState>();
  readonly #sprites = new Map<string, WaveformFadeSprites>();

  reset() {
    this.#levels.clear();
    this.clearSprites();
  }

  clearSprites() {
    this.#sprites.clear();
  }

  #levelState(idChStr: string, level: number): WaveformLevelState {
    const previous = this.#levels.get(idChStr);
    if (!previous) {
      const next = { level, previousLevel: null, startedAt: 0 };
      this.#levels.set(idChStr, next);
      return next;
    }
    if (previous.level === level) {
      return previous;
    }

    const next = { level, previousLevel: previous.level, startedAt: 0 };
    this.#levels.set(idChStr, next);
    return next;
  }

  draw(
    idChStr: string,
    level: number,
    rowContainer: Container,
    rowY: number,
    wavAlpha: number,
    renderWaveformTexture: (level: number, requestMissingTiles: boolean) => Texture | null,
  ) {
    let levelState = this.#levelState(idChStr, level);
    const currentTexture = renderWaveformTexture(levelState.level, true);
    if (currentTexture && levelState.previousLevel !== null && levelState.startedAt <= 0) {
      levelState = { ...levelState, startedAt: performance.now() };
      this.#levels.set(idChStr, levelState);
    }
    const fadeElapsed = performance.now() - levelState.startedAt;
    const fadeProgress =
      levelState.previousLevel === null || levelState.startedAt <= 0
        ? levelState.previousLevel === null
          ? 1
          : 0
        : Math.min(fadeElapsed / WAVEFORM_LEVEL_CROSSFADE_MS, 1);
    const fadeAlpha = equalPowerFade(fadeProgress);
    const previousTexture =
      levelState.previousLevel !== null && fadeProgress < 1
        ? renderWaveformTexture(levelState.previousLevel, false)
        : null;
    if (!currentTexture && !previousTexture) return;

    const fadeSprites: WaveformFadeSprites = {
      baseAlpha: wavAlpha,
      startedAt: levelState.startedAt,
    };
    if (previousTexture) {
      const previousSprite = new Sprite(previousTexture);
      previousSprite.y = rowY;
      previousSprite.alpha = wavAlpha * fadeAlpha.previous;
      rowContainer.addChild(previousSprite);
      fadeSprites.previous = previousSprite;
    }
    if (currentTexture) {
      const currentSprite = new Sprite(currentTexture);
      currentSprite.y = rowY;
      currentSprite.alpha = previousTexture ? wavAlpha * fadeAlpha.current : wavAlpha;
      rowContainer.addChild(currentSprite);
      fadeSprites.current = currentSprite;
    }
    if (previousTexture && currentTexture && fadeProgress < 1) {
      this.#sprites.set(idChStr, fadeSprites);
    } else if (currentTexture && levelState.previousLevel !== null) {
      this.#levels.set(idChStr, { ...levelState, previousLevel: null });
    }
  }

  advance(timestamp: number) {
    let hasWaveformFade = false;
    this.#sprites.forEach((fade, idChStr) => {
      const progress = Math.min(
        Math.max((timestamp - fade.startedAt) / WAVEFORM_LEVEL_CROSSFADE_MS, 0),
        1,
      );
      const alpha = equalPowerFade(progress);
      if (fade.previous) fade.previous.alpha = fade.baseAlpha * alpha.previous;
      if (fade.current) fade.current.alpha = fade.baseAlpha * alpha.current;
      if (progress < 1) {
        hasWaveformFade = true;
      } else {
        this.#sprites.delete(idChStr);
        const state = this.#levels.get(idChStr);
        if (state) this.#levels.set(idChStr, { ...state, previousLevel: null });
      }
    });

    return hasWaveformFade;
  }
}
