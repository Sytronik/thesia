export function vsixTarget(platform = process.platform, arch = process.arch) {
  const target = `${platform}-${arch}`;
  if (!["linux-x64", "win32-x64", "darwin-arm64", "darwin-x64"].includes(target)) {
    throw new Error(`Unsupported native VSIX target: ${target}`);
  }
  return target;
}
