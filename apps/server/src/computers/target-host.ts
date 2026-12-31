import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { CLOUD_CHAT_SOURCE_ID } from "@openwork/types/den/computers";
import { desktopConfigSchema } from "@openwork/types/den/desktop-policies-runtime";
import { computerRunnerAccessResponseSchema } from "@openwork/types/den/computers";
import type { ComputerSharingSettings } from "@openwork/types/computer-sharing";
import { agentPermissionRulesOf } from "../agent-permission-engine.js";
import { createIncomingRunner } from "./incoming-runner.js";
import { createIncomingSandbox } from "./incoming-sandbox.js";
import type { RunnerCredential } from "./runner-credential.js";
import { createRunnerDen } from "./runner-den.js";
import { incomingFolderGrant } from "./sharing-settings.js";

export async function runEnrolledSandbox(options: {
  baseUrl: string; proof: string; sources: string[]; id: string; directory: string; signal: AbortSignal; ready(): void;
}) {
  const { baseUrl, proof, id, directory, sources, signal } = options;
  const credential = { baseUrl, token: "enrolled" };
  const request = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("Authorization", `Enrollment ${proof}`);
    return fetch(input, { ...init, headers, redirect: "error" });
  };
  const api = createRunnerDen(credential, request);
  const workspaceKey = createHash("sha256").update(`${baseUrl}:${id}`).digest("hex");
  const root = join(directory, "workspaces", workspaceKey);
  const project = join(root, "project");
  await mkdir(project, { recursive: true, mode: 0o700 });
  if (await realpath(project) !== project) throw new Error("Enrollment workspace changed.");
  const stopped = new AbortController();
  const active = AbortSignal.any([signal, stopped.signal]);
  const admit = async () => {
    const access = computerRunnerAccessResponseSchema.parse(await api("/v1/computer-runners/access", active));
    return !active.aborted && access.organizationAllows && access.choice === "allow" && access.grants.some(
      grant => !grant.revokedAt && grant.source.kind === "computer" && sources.includes(grant.source.id));
  };
  const cloud = createIncomingSandbox({ configPath: join(root, "cloud", "config.json") }, { admit });
  const desktop = createIncomingSandbox({ configPath: join(root, "desktop", "config.json") }, {
    admit, target: { directory: project, excluded: [] },
  });
  const runner = createIncomingRunner({
    fetch: request, available: admit,
    settings: async (_, assignment) => ({
      enabled: !active.aborted, workspaceKey,
      folders: assignment?.source.id === CLOUD_CHAT_SOURCE_ID ? [] : [{ path: "/workspace", access: "edit" }],
      sources: sources.map(source => ({ kind: "computer", id: source })),
    }),
    sandbox: {
      async stop() { await Promise.all([cloud.stop(), desktop.stop()]); },
      run: (call, folders, abort, key) => key ? cloud.run(call, folders, abort, key) : desktop.run(call, folders, abort),
      readPreview: cloud.readPreview,
    },
    rejected: () => stopped.abort(), featureOff: () => stopped.abort(),
  });
  try {
    if (!await admit()) throw new Error("Sandbox access was refused.");
    await api("/v1/computer-runners/commands", active);
    runner.update(credential);
    options.ready();
    if (!active.aborted) await new Promise<void>(resolve => active.addEventListener("abort", () => resolve(), { once: true }));
    if (!signal.aborted) throw new Error("The computer stopped accepting work.");
  } finally {
    runner.close();
    await Promise.all([cloud.close(), desktop.close()]);
  }
}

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
