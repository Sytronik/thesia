import { platform } from "@tauri-apps/plugin-os";

export function isWindows() {
  return platform() === "windows";
}

export function isApple() {
  const currentPlatform = platform();
  return currentPlatform === "macos" || currentPlatform === "ios";
}
