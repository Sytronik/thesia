import { randomUUID } from "node:crypto";
import type { Memento } from "vscode";
import type { UserSettings } from "@thesia/viewer/api/host";
import type { UserSettingsPatch } from "@thesia/viewer/api/host";

const settingsKey = "thesia.userSettings";
type StoredUserSettings = UserSettings & { revision?: number; writerId?: string };

export const defaultUserSettings: UserSettings = {
  specSetting: { winMillisec: 40, tOverlap: 4, fOverlap: 1, freqScale: "Mel" },
  dBRange: 100,
  blend: 0.5,
  controlsVisible: true,
  commonNormalize: { type: "Off" },
  commonGuardClipping: "ReduceGlobalLevel",
};

export function mergeUserSettings(current: UserSettings, patch: UserSettingsPatch): UserSettings {
  return {
    specSetting: { ...current.specSetting, ...patch.specSetting },
    dBRange: patch.dBRange ?? current.dBRange,
    blend: patch.blend ?? current.blend,
    controlsVisible: patch.controlsVisible ?? current.controlsVisible ?? true,
    commonNormalize: patch.commonNormalize ?? current.commonNormalize,
    commonGuardClipping: patch.commonGuardClipping ?? current.commonGuardClipping,
  };
}

export function globalUserSettings(store: Memento) {
  const writerId = randomUUID();
  let latest = store.get<StoredUserSettings>(settingsKey);
  let pending = Promise.resolve();

  // Accept newer writes from other windows, but ignore delayed storage events.
  // Settings saved before revision tracking start at zero.
  function remember(value: StoredUserSettings | undefined) {
    if (value && (!latest || (value.revision ?? 0) > (latest.revision ?? 0))) {
      latest = value;
    }
    return latest;
  }

  function readLatest() {
    // Memento exposes local writes before they settle, even after rejection.
    // Only the successful update below can advance our own saved settings.
    const value = store.get<StoredUserSettings>(settingsKey);
    return value?.writerId === writerId ? latest : remember(value);
  }

  return {
    read: readLatest,
    update(patch: UserSettingsPatch) {
      const write = pending.then(async () => {
        const current = readLatest();
        const next = {
          ...mergeUserSettings(current ?? defaultUserSettings, patch),
          revision: (current?.revision ?? 0) + 1,
          writerId,
        };
        await store.update(settingsKey, next);
        remember(next);
      });
      pending = write.catch(() => {});
      return write;
    },
  };
}

export function validateUserSettings(config: UserSettings) {
  if (typeof config.controlsVisible !== "boolean")
    throw new Error("Invalid control panel visibility.");
  if (!Number.isFinite(config.blend) || config.blend < 0 || config.blend > 1) {
    throw new Error("Blend must be between 0 and 1.");
  }
  const normalization = config.commonNormalize;
  if (
    normalization.type !== "Off" &&
    (!Number.isFinite(normalization.target) || normalization.target > 0)
  ) {
    throw new Error("The normalization target must be finite and at most 0 dB.");
  }
}

export async function migrateUserSettings(globalState: Memento, workspaceState: Memento) {
  const legacy = workspaceState.get<UserSettings>(settingsKey);
  if (legacy) {
    if (!globalState.get(settingsKey)) await globalState.update(settingsKey, legacy);
    await workspaceState.update(settingsKey, undefined);
  }
}
