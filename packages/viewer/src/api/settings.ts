import type { UserSettings, UserSettingsPatch } from "./host";

// Send only fields whose effective values changed. Global persistence also merges
// just those fields so a panel cannot overwrite another panel's preferences.
export function settingsDiff(before: UserSettings, after: UserSettings): UserSettingsPatch {
  const patch: UserSettingsPatch = {};
  if (before.controlsVisible !== after.controlsVisible)
    patch.controlsVisible = after.controlsVisible;
  if (before.blend !== after.blend) patch.blend = after.blend;
  if (before.dBRange !== after.dBRange) patch.dBRange = after.dBRange;
  if (before.commonGuardClipping !== after.commonGuardClipping)
    patch.commonGuardClipping = after.commonGuardClipping;
  const a = before.commonNormalize,
    b = after.commonNormalize;
  if (a.type !== b.type || (a.type !== "Off" && b.type !== "Off" && a.target !== b.target))
    patch.commonNormalize = b;
  const spec = Object.entries(after.specSetting).filter(
    ([key, value]) => before.specSetting[key as keyof UserSettings["specSetting"]] !== value,
  );
  if (spec.length) patch.specSetting = Object.fromEntries(spec);
  return patch;
}

export function blendWriter(save: (value: number) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: number | undefined;
  function flush() {
    clearTimeout(timer);
    if (pending === undefined) return;
    const value = pending;
    pending = undefined;
    save(value);
  }
  return {
    flush,
    edit(value: number) {
      pending = value;
      clearTimeout(timer);
      timer = setTimeout(flush, 150);
    },
  };
}
