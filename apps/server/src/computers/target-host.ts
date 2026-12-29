import { setTimeout as delay } from "node:timers/promises";
import { desktopConfigSchema } from "@openwork/types/den/desktop-policies-runtime";
import { computerRunnerAccessResponseSchema } from "@openwork/types/den/computers";
import type { ComputerSharingSettings } from "@openwork/types/computer-sharing";
import { agentPermissionRulesOf } from "../agent-permission-engine.js";
import { createIncomingRunner } from "./incoming-runner.js";
import { createIncomingSandbox } from "./incoming-sandbox.js";
import type { RunnerCredential } from "./runner-credential.js";
import { createRunnerDen } from "./runner-den.js";
import { incomingFolderGrant } from "./sharing-settings.js";

interface Target {
  directory: string;
  configPath: string;
  excluded: string[];
  sourceId: string;
  write: boolean;
  signal: AbortSignal;
  ready(): void;
  refresh(signal: AbortSignal): Promise<RunnerCredential>;
  verify(signal: AbortSignal): Promise<unknown>;
}

export async function runTarget(options: Target) {
  const stopped = new AbortController();
  const signal = AbortSignal.any([options.signal, stopped.signal]);
  const stop = () => stopped.abort();
  const source = { kind: "computer", id: options.sourceId } as const;
  const settings: ComputerSharingSettings = {
    enabled: true, sources: [source], folders: [{ path: "/workspace", access: options.write ? "edit" : "read" }],
  };
  const grant = incomingFolderGrant(settings.folders, false);
  if (!grant) throw new Error("Invalid target folder.");
  let credential = await options.refresh(signal);
  let reporting = false;
  async function admit() {
    if (signal.aborted) return false;
    try {
      const policy = desktopConfigSchema.parse(await options.verify(signal));
      if (agentPermissionRulesOf(policy).some(rule => ["shell", "edit", "external_directory"].includes(rule.action) && rule.effect !== "allow")) return false;
      const access = computerRunnerAccessResponseSchema.parse(await createRunnerDen(credential)("/v1/computer-runners/access", signal));
      return !signal.aborted && access.organizationAllows && (!reporting || (access.choice === "allow" && access.grants.some(item =>
        item.source.kind === "computer" && item.source.id === source.id && !item.revokedAt
        && item.folders.length === 1 && item.folders[0] === "/workspace"
        && (options.write ? item.writableFolders.length === 1 && item.writableFolders[0] === "/workspace" : !item.writableFolders.length))));
    } catch { return false; }
  }
  const sandbox = createIncomingSandbox({ configPath: options.configPath }, {
    target: { directory: options.directory, excluded: options.excluded }, admit,
  });
  const runner = createIncomingRunner({
    sandbox, settings: async () => settings, available: admit,
    rejected: current => { if (current === credential) stop(); }, featureOff: stop,
  });
  const report = (enabled: boolean, abort: AbortSignal) => createRunnerDen(credential)("/v1/computer-runners/access", abort, {
    method: "PUT", body: enabled ? { choice: "allow", grants: [{ source, ...grant }] } : { choice: "off", grants: [] },
  });
  try {
    const check = await sandbox.run({ tool: "shell", input: { command: "test -d /workspace", cwd: "/workspace", timeoutMs: 10_000 } }, settings.folders, signal);
    if (check.metadata.exitCode !== 0) throw new Error("The sandbox cannot open the shared folder.");
    reporting = true;
    await report(true, signal);
    if (!await admit()) throw new Error("Computer access was not granted.");
    await createRunnerDen(credential)("/v1/computer-runners/commands", signal);
    runner.update(credential);
    options.ready();
    while (!signal.aborted) {
      await delay(10_000, undefined, { signal });
      const next = await options.refresh(signal);
      if (next.token !== credential.token) {
        credential = next;
        runner.update(credential);
      }
      if (!await admit()) throw new Error("Computer access is no longer available.");
    }
    if (!options.signal.aborted) throw new Error("Computer disconnected.");
  } finally {
    stop();
    runner.close();
    await Promise.all([sandbox.close(), reporting && report(false, AbortSignal.timeout(5_000)).catch(() => undefined)]);
  }
}
