import { win32 } from "node:path";

export function sandboxWorkspace(directory: string, platform = process.platform) {
  return platform === "win32" ? "/workspace" : directory;
}

export function windowsSandboxFolder(value: string) {
  const path = value.replaceAll("/", "\\");
  const parts = path.slice(3).split("\\");
  if (!/^[a-z]:\\/i.test(path) || win32.normalize(path) !== path || parts.some(part =>
    !part || /[. ]$|[<>:"|?*\x00-\x1f]/u.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error("Choose a folder on a Windows drive, not a drive root, network share or device path.");
  }
  return path;
}

export function windowsGuestFolder(path: string) {
  return `/mnt/${path[0].toLowerCase()}/${path.slice(3).replaceAll("\\", "/")}`;
}
