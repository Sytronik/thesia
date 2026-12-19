import { platform } from "@tauri-apps/plugin-os";

export function isApple() {
  const currentPlatform = platform();
  return currentPlatform === "macos" || currentPlatform === "ios";
}

export function isWindows() {
  const currentPlatform = platform();
  return currentPlatform === "windows";
}
