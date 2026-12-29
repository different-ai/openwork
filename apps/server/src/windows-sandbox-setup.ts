import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "./workspace-kv-store.js";

export type WindowsSandboxReadiness = "ready" | "turn_on" | "turning_on" | "restart" | "firmware" | "unknown";
export type WindowsSandboxSetupFailure = "declined" | "failed";
type PowerShellResult = { code: number; stdout: string };
type WindowsSandboxSetupDeps = {
  powershell?: (script: string, timeoutMs: number) => Promise<PowerShellResult>;
  libraryPresent?: () => Promise<boolean>;
};

const FEATURE = "HypervisorPlatform";
const ENABLED = 1;
const NEEDS_RESTART = 3010;
const DECLINED = 1223;
const PROBE_TIMEOUT_MS = 60_000;

const PROBE = [
  "$ErrorActionPreference = 'Stop'",
  `$feature = Get-CimInstance -ClassName Win32_OptionalFeature -Filter "Name='${FEATURE}'"`,
  "$computer = Get-CimInstance -ClassName Win32_ComputerSystem",
  "$processor = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1",
  "@{ feature = $feature.InstallState; hypervisor = $computer.HypervisorPresent; firmware = $processor.VirtualizationFirmwareEnabled } | ConvertTo-Json -Compress",
].join("\n");

const TURN_ON = [
  "$ErrorActionPreference = 'Stop'",
  "$dism = Join-Path $env:SystemRoot 'System32\\dism.exe'",
  `$options = '/Online', '/Enable-Feature', '/FeatureName:${FEATURE}', '/All', '/NoRestart', '/Quiet'`,
  `try { $setup = Start-Process -FilePath $dism -ArgumentList $options -Verb RunAs -WindowStyle Hidden -Wait -PassThru } catch { exit ${DECLINED} }`,
  "exit $setup.ExitCode",
].join("\n");

const systemFile = (...parts: string[]) => join(process.env.SystemRoot ?? "C:\\Windows", "System32", ...parts);

function runPowerShell(script: string, timeoutMs: number): Promise<PowerShellResult> {
  return new Promise((resolve, reject) => {
    execFile(systemFile("WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true, timeout: timeoutMs, maxBuffer: 16_384,
    }, (error, stdout) => {
      if (error && typeof error.code !== "number") reject(error);
      else resolve({ code: typeof error?.code === "number" ? error.code : 0, stdout });
    });
  });
}

function windowsSandboxReadiness(stdout: string, libraryPresent: boolean): WindowsSandboxReadiness {
  const facts: unknown = JSON.parse(stdout);
  if (!isRecord(facts) || typeof facts.feature !== "number" || typeof facts.hypervisor !== "boolean") return "unknown";
  const virtualizationOffAtStartup = !facts.hypervisor && facts.firmware === false;
  if (virtualizationOffAtStartup) return "firmware";
  if (facts.feature !== ENABLED) return "turn_on";
  return facts.hypervisor && libraryPresent ? "ready" : "restart";
}

export function createWindowsSandboxSetup({ powershell = runPowerShell, libraryPresent = () => access(systemFile("WinHvPlatform.dll")).then(() => true, () => false) }: WindowsSandboxSetupDeps = {}) {
  let known: WindowsSandboxReadiness | undefined;
  let probing: Promise<WindowsSandboxReadiness> | undefined;
  let turningOn: Promise<void> | undefined;
  let needsRestart = false;
  let failure: WindowsSandboxSetupFailure | null = null;

  async function probe(): Promise<WindowsSandboxReadiness> {
    const library = await libraryPresent();
    try {
      const { code, stdout } = await powershell(PROBE, PROBE_TIMEOUT_MS);
      const readiness = code === 0 ? windowsSandboxReadiness(stdout, library) : "unknown";
      if (readiness !== "unknown") {
        known = readiness;
        return readiness;
      }
    } catch {
      console.warn("[openwork:sandbox] Windows did not answer the virtualization check");
    }
    return library ? "ready" : "unknown";
  }

  async function run() {
    failure = "failed";
    try {
      const { code } = await powershell(TURN_ON, 10 * 60_000);
      needsRestart = code === NEEDS_RESTART;
      const changed = needsRestart || (code === 0 && await probe() !== "turn_on");
      failure = changed ? null : code === DECLINED ? "declined" : "failed";
      if (failure) console.warn("[openwork:sandbox] Windows did not turn on virtualization", { code });
    } catch {
      console.warn("[openwork:sandbox] Windows did not finish turning on virtualization");
    }
  }

  return {
    async readiness(): Promise<{ state: WindowsSandboxReadiness; failure: WindowsSandboxSetupFailure | null }> {
      if (turningOn) return { state: "turning_on", failure: null };
      if (needsRestart) return { state: "restart", failure: null };
      if (!known) probing ??= probe().finally(() => { probing = undefined; });
      const state = known ?? await probing ?? "unknown";
      return { state, failure: state === "turn_on" ? failure : null };
    },
    turnOn(): void {
      turningOn ??= run().finally(() => { known = undefined; turningOn = undefined; });
    },
  };
}

export const windowsSandboxSetup = createWindowsSandboxSetup();
