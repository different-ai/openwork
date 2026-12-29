import { managedDesktopPolicy } from "./managed-desktop-policy.js";
import { loadSandboxImageSdk } from "./packaged-sandbox-assets.js";
import { checkSandboxPlatform, sandboxFailure, windowsSetupStep } from "./sandbox-preparation.js";
import type { ServerConfig } from "./types.js";
import { windowsSandboxSetup } from "./windows-sandbox-setup.js";

export type SandboxSupport = {
  state: "ready" | "unchecked" | "turn_on" | "turning_on" | "restart" | "unavailable";
  message: string | null;
  action: string | null;
};
type SandboxSupportDeps = {
  platform?: NodeJS.Platform;
  access?: () => Promise<{ available?: boolean; scope: string }>;
  setup?: Pick<typeof windowsSandboxSetup, "readiness" | "turnOn">;
  check?: () => Promise<void>;
  loadRuntime?: () => Promise<unknown>;
};

export function createSandboxSupport(config: ServerConfig, {
  platform = process.platform,
  access = () => managedDesktopPolicy(config).localSandboxAccess(),
  setup = windowsSandboxSetup,
  check = () => checkSandboxPlatform("local"),
  loadRuntime = loadSandboxImageSdk,
}: SandboxSupportDeps = {}) {
  async function windowsSupport(): Promise<SandboxSupport | null> {
    const { available, scope } = await access();
    if (!available) {
      return scope === "unverified"
        ? { state: "unavailable", message: "OpenWork couldn't check whether the sandbox is available.", action: "Check your connection, then open this page again." }
        : { state: "unavailable", message: "The sandbox isn't available on this Windows computer yet.", action: null };
    }
    const { state, failure } = await setup.readiness();
    if (state !== "turn_on" && state !== "turning_on" && state !== "restart") return null;
    return { state, message: null, action: null, ...windowsSetupStep(state, failure) };
  }

  async function read(): Promise<SandboxSupport> {
    const windows = platform === "win32" ? await windowsSupport() : null;
    if (windows) return windows;
    if (platform !== "win32" && platform !== "darwin") return { state: "unchecked", message: null, action: null };
    try {
      await check();
      if (platform === "win32") await loadRuntime();
      return { state: "ready", message: null, action: null };
    } catch (error) {
      const { message, action } = sandboxFailure(error).detail;
      return { state: "unavailable", message, action };
    }
  }

  return {
    read,
    async turnOn(): Promise<SandboxSupport> {
      const current = await read();
      if (current.state !== "turn_on") return current;
      setup.turnOn();
      return read();
    },
  };
}
