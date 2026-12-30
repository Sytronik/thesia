import type { Memento } from "vscode";
import type { UserSettings } from "@thesia/viewer/api/host";
import type { UserSettingsPatch } from "@thesia/viewer/api/host";

const settingsKey = "thesia.userSettings";

export const defaultUserSettings: UserSettings = {
  specSetting: { winMillisec: 40, tOverlap: 4, fOverlap: 1, freqScale: "Mel" },
  dBRange: 100,
  blend: 0.5,
  commonNormalize: { type: "Off" },
  commonGuardClipping: "ReduceGlobalLevel",
};

export function mergeUserSettings(current: UserSettings, patch: UserSettingsPatch): UserSettings {
  return {
    specSetting: { ...current.specSetting, ...patch.specSetting },
    dBRange: patch.dBRange ?? current.dBRange,
    blend: patch.blend ?? current.blend,
    commonNormalize: patch.commonNormalize ?? current.commonNormalize,
    commonGuardClipping: patch.commonGuardClipping ?? current.commonGuardClipping,
  };
}

export function globalUserSettings(store: Memento) {
  // A delayed VS Code storage event can temporarily expose an older value after
  // update resolves. Merge each panel's patch into the last successful write.
  let latest = store.get<UserSettings>(settingsKey);
  let pending = Promise.resolve();

  return {
    read: () => latest,
    update(patch: UserSettingsPatch) {
      const write = pending.then(async () => {
        const next = mergeUserSettings(latest ?? defaultUserSettings, patch);
        await store.update(settingsKey, next);
        latest = next;
      });
      pending = write.catch(() => {});
      return write;
    },
  };
}

export function validateUserSettings(config: UserSettings) {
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
