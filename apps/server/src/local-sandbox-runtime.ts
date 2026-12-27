import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { sandboxName, sandboxErrorCode, shellQuote, type SandboxCreateProgress, type SandboxHandle, type SandboxProvider } from "@openwork/sandbox";
import type { MicrosandboxMount } from "@openwork/sandbox-microsandbox";
import type { ComputerToolCall } from "@openwork/types/den/computers";
import type { ServerConfig } from "./types.js";
import installed from "./mods/installed.js";
import { openWorkspaceSandbox, workspaceSandboxProviders, type WorkspaceSandboxProvider } from "./workspace-sandbox-provider.js";
import { managedDesktopPolicy } from "./managed-desktop-policy.js";
import { runtimeDbPath } from "./runtime-db.js";
import { sandboxResources } from "./sandbox-resources.js";
import { sandboxWorkspace } from "./sandbox-paths.js";
import { isEngineGlobalRuntimeConfigId, onRuntimeOpencodeConfigWrite, readGlobalRuntimeOpencodeConfig, runtimeExternalDirectory } from "./runtime-opencode-config-store.js";
import { protectedMountPaths, resolveSandboxMounts, SandboxFolderError, sandboxMountFingerprint, sandboxMountFingerprintForWrite, sandboxMountGrants } from "./sandbox-mounts.js";
import { createSandboxToolHost, SANDBOX_TOOL_NAMES, sandboxToolSchemas, type SandboxToolCall } from "./sandbox-tool-host.js";
import { readAppliedSandboxSettings, readSandboxSettings, type SandboxSettings } from "./sandbox-settings-store.js";
import { loadSandboxImageSdk, packagedSandboxResources, prepareSandboxGuestImage, sandboxImagePin } from "./packaged-sandbox-assets.js";
import { checkSandboxPlatform, sandboxFailure, sandboxPreparationDurations, sandboxPreparationTimeout, sandboxStatus, type SandboxStatusResponse, type SandboxStepId } from "./sandbox-preparation.js";

const OPERATION_TIMEOUT = { timeoutMs: 120_000 };
type Entry = { provider: SandboxProvider; handle: SandboxHandle; workspaceId: string; fingerprint: string; scope: string; generation: number; invalidated?: boolean };
export type LocalSandboxRuntimeDeps = {
  access?: () => Promise<{ enabled: boolean; scope: string; hostDenied?: boolean; hostPolicyVerified?: boolean; useRequired?: boolean }>;
  settings?: () => Promise<SandboxSettings>;
  prepareTimeoutMs?: number;
  onTiming?: (reason: string, operations: Readonly<Record<string, number>>) => void;
  externalDirectories?: () => Promise<Record<string, unknown>>;
  provider?: (mounts: readonly MicrosandboxMount[]) => Promise<SandboxProvider>;
};

export function createLocalSandboxRuntime(config: ServerConfig, deps: LocalSandboxRuntimeDeps = {}) {
  const providers = workspaceSandboxProviders(installed.get("sandbox.provider", config.sandboxProviders));
  const entries = new Map<string, Entry>();
  const mountEpochs = new Map<string, { generation: number; fingerprint?: string }>();
  const createNames = new Map<string, string>();
  let platformChecked = false;
  const queues = new Map<string, Promise<unknown>>();
  const access = deps.access ?? (() => managedDesktopPolicy(config).localSandboxAccess());
  const settings = deps.settings ?? (async () => {
    const [desired, applied] = await Promise.all([readSandboxSettings(config), readAppliedSandboxSettings(config)]);
    return { useSandbox: desired.useSandbox, forceSandbox: applied.forceSandbox };
  });
  const directories = deps.externalDirectories ?? (async () => runtimeExternalDirectory(await readGlobalRuntimeOpencodeConfig(config)));
  const statuses = new Map<string, SandboxStatusResponse>();
  const preparing = new Map<string, Promise<Entry | undefined>>();
  const consumed = new WeakSet<Promise<Entry | undefined>>();
  const folderNotices = new Set<string>();
  const timeoutMs = deps.prepareTimeoutMs ?? 180_000;
  const imageSource = process.versions.electron && !("defaultApp" in process && process.defaultApp === true) ? "bundled" : "download";
  let durations: { cold: number | null; warm: number | null } = { cold: null, warm: null };
  let readDurations: ReturnType<typeof sandboxPreparationDurations.get> | undefined;
  const durationsKey = "__install__";
  const installScope = createHash("sha256").update(runtimeDbPath(config)).digest("hex");
  let closed = false;

  function workspace(directory: string) {
    const found = config.workspaces.find(workspace => resolve(workspace.path) === resolve(directory));
    if (!found) throw new Error("The sandbox can only be used in a project folder opened in OpenWork. Nothing ran on this computer.");
    return found;
  }
  function serial<T>(directory: string, work: () => Promise<T>): Promise<T> {
    const previous = queues.get(directory) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(work);
    queues.set(directory, pending);
    void pending.finally(() => { if (queues.get(directory) === pending) queues.delete(directory); }).catch(() => undefined);
    return pending;
  }
  async function destroy(entry: Pick<Entry, "provider" | "handle">) {
    try { await entry.provider.destroy(entry.handle, OPERATION_TIMEOUT); }
    catch (error) { if (sandboxErrorCode(error) !== "not_found") throw error; }
  }
  async function stop(directory: string) {
    const entry = entries.get(directory);
    if (!entry) return;
    if (entry.invalidated) await destroy(entry);
    else {
      const observed = await entry.provider.inspect(entry.handle).catch(error => {
        if (sandboxErrorCode(error) === "not_found") return undefined;
        throw error;
      });
      if (observed?.state === "error") await destroy(entry);
      else if (observed && observed.state !== "missing" && observed.state !== "stopped") {
        await entry.provider.stop(entry.handle, OPERATION_TIMEOUT).catch(error => {
          if (sandboxErrorCode(error) !== "not_found") throw error;
        });
      }
    }
    entries.delete(directory);
  }
  async function mountsFor(directory: string) {
    const grants = await directories();
    return resolveSandboxMounts(sandboxMountGrants(directory, grants, config.readOnly), protectedMountPaths(config), grants);
  }
  function setMode(directory: string, mode: SandboxStatusResponse["mode"]) {
    const previous = statuses.get(directory);
    if (!previous || mode === "off" || previous.mode === "off") statuses.set(directory, sandboxStatus(mode, imageSource));
    else previous.mode = mode;
  }
  function mountEpoch(directory: string) {
    let epoch = mountEpochs.get(directory);
    if (!epoch) { epoch = { generation: 0 }; mountEpochs.set(directory, epoch); }
    return epoch;
  }
  async function admission(computer = false, binding?: WorkspaceSandboxProvider) {
    const [permission, local] = await Promise.all([access(), settings()]);
    const mode: SandboxStatusResponse["mode"] = closed ? "off"
      : local.forceSandbox || permission.hostDenied || permission.hostPolicyVerified === false ? "force"
      : permission.enabled && (local.useSandbox || permission.useRequired) ? "use" : "off";
    const egress: "all" | "none" = computer && mode === "off" ? "all" : "none";
    const namespace = binding ? `\nprovider:${binding.providerId}:${binding.revision}:${binding.workspaceId}` : "";
    const scope = createHash("sha256").update(`${installScope}\n${permission.scope}${egress === "all" ? "\nlocal-computer" : ""}${namespace}`).digest("hex");
    return { mode, scope, enabled: permission.enabled, egress };
  }
  const disabled = () => new Error("Sandbox tools are disabled or OpenWork couldn't verify that they are available. Nothing ran on this computer.");

  async function prepareNow(directory: string, workspaceId: string, reason: string, computer = false) {
    if (closed) return;
    const binding = providers.get(workspaceId);
    const previous = statuses.get(directory);
    let mode = previous?.mode ?? "off";
    let status: SandboxStatusResponse | undefined;
    let step: SandboxStepId | undefined;
    let warm = false;
    let activeSince = 0;
    let timedOut = false;
    const elapsed: Partial<Record<SandboxStepId, number>> = {};
    const begin = (next: SandboxStepId) => {
      if (!status || next === step || timedOut) return;
      const now = performance.now();
      if (step) elapsed[step] = Math.round(now - activeSince);
      const index = status.steps.findIndex(item => item.id === next);
      status.steps.forEach((item, i) => { item.state = i < index ? "done" : i === index ? "active" : "waiting"; });
      activeSince = now;
      step = next;
    };
    const publish = () => {
      if (status) return status;
      status = sandboxStatus(mode, imageSource);
      status.state = "preparing";
      status.startedAt = Date.now();
      status.lastPrepareMs = previous?.lastPrepareMs ?? null;
      status.imageBytes = previous?.imageBytes ?? null;
      statuses.set(directory, status);
      return status;
    };
    const fail = (error: unknown) => {
      const current = publish();
      current.error = sandboxFailure(error, step).detail;
      current.state = current.error.retryable ? "failed" : "unsupported";
      console.warn("[openwork:sandbox] preparation failed", { code: current.error.code });
    };
    const operations: Record<string, number> = {};
    const attemptStarted = performance.now();
    const abort = AbortSignal.timeout(timeoutMs);
    const bounded = async <T>(name: string, operation: Promise<T>): Promise<T> => {
      const start = performance.now();
      let onTimeout: (() => void) | undefined;
      try {
        return await Promise.race([operation, new Promise<never>((_, reject) => {
          onTimeout = () => { timedOut = true; reject(sandboxPreparationTimeout()); };
          if (abort.aborted) onTimeout();
          else abort.addEventListener("abort", onTimeout, { once: true });
        })]);
      } finally {
        if (onTimeout) abort.removeEventListener("abort", onTimeout);
        operations[name] = Math.round(performance.now() - start);
      }
    };
    let cleanup: Entry | undefined;
    try {
      const authority = await bounded("authority", admission(computer, binding));
      mode = authority.mode;
      setMode(directory, mode);
      if (closed) return;
      if (mode === "off" && reason !== "tool") { await bounded("stop", stop(directory)); return; }
      if (!authority.enabled) { await bounded("stop", stop(directory)); throw disabled(); }
      if (!binding && !deps.provider && !platformChecked) {
        await bounded("platform", checkSandboxPlatform("local"));
        platformChecked = true;
      }
      const epoch = mountEpoch(directory);
      let mounts: MicrosandboxMount[];
      let generation: number;
      do {
        generation = epoch.generation;
        mounts = await bounded("mounts", mountsFor(directory).catch(error => { throw error instanceof SandboxFolderError ? error : new SandboxFolderError(directory, error); }));
      } while (generation !== epoch.generation);
      const fingerprint = sandboxMountFingerprint(mounts);
      epoch.fingerprint = fingerprint;
      const nameKey = `${directory}\n${authority.scope}`;
      const key = createNames.get(nameKey) ?? sandboxName(authority.scope, "tools", workspaceId);
      let entry = entries.get(directory);
      if (entry && (entry.invalidated || entry.workspaceId !== workspaceId || entry.scope !== authority.scope || entry.generation !== generation || entry.fingerprint !== fingerprint)) {
        if (entry.generation !== generation || entry.fingerprint !== fingerprint) folderNotices.add(directory);
        publish();
        begin("start");
        entry.invalidated = true;
        await bounded("destroy", destroy(entry));
        entries.delete(directory);
        entry = undefined;
        step = undefined;
      }
      if (entry) {
        cleanup = entry;
        entry.handle = await bounded("inspect", entry.provider.inspect(entry.handle).catch(error => {
          if (sandboxErrorCode(error) === "not_found" && entry) return { ...entry.handle, state: "missing" };
          throw error;
        }));
        if (entry.handle.state === "running" && previous?.state === "ready") return entry;
        if (entry.handle.state === "missing" || entry.handle.state === "error") {
          entry.invalidated = true;
          publish();
          await bounded("destroy", destroy(entry));
          cleanup = undefined;
          entries.delete(directory);
          entry = undefined;
        }
      }
      const current = publish();
      current.folders = mounts.map(mount => ({
        path: process.platform === "win32" ? mount.hostPath : mount.guestPath,
        kind: mount.guestPath === sandboxWorkspace(directory) ? "workspace" : "folder", access: mount.access,
      }));
      readDurations ??= sandboxPreparationDurations.get(config, durationsKey).catch(() => undefined);
      durations = await bounded("durationsRead", readDurations) ?? durations;
      readDurations = Promise.resolve(undefined);
      const estimate = (cached: boolean) => { warm = cached; current.estimatedRemainingMs = cached ? durations.warm : durations.cold; };
      if (!entry) {
        begin("download");
        let provider: SandboxProvider;
        if (binding) {
          if (workspace(directory).id !== workspaceId) throw disabled();
          provider = await bounded("provider", openWorkspaceSandbox(binding, { workspaceId, mounts, egress: authority.egress, signal: abort }, key));
          const current = await bounded("providerAccess", admission(computer, binding));
          if (closed || !current.enabled || current.scope !== authority.scope || workspace(directory).id !== workspaceId
            || epoch.generation !== generation || fingerprint !== sandboxMountFingerprint(await bounded("providerMounts", mountsFor(directory)))) throw disabled();
        } else if (deps.provider) provider = await bounded("provider", deps.provider(mounts));
        else {
          const sdk = await bounded("sdk", loadSandboxImageSdk());
          const resources = packagedSandboxResources();
          const pin = sandboxImagePin();
          if (!resources) {
            const cached = await bounded("imageLookup", sdk.Image.get(pin.reference).then(image => image.manifestDigest === pin.manifestDigest, () => false));
            estimate(cached);
            if (cached) begin("start");
          }
          const image = await bounded("image", prepareSandboxGuestImage(sdk, resources, process.arch, (size, cached) => {
            if (timedOut) return;
            current.imageBytes = size;
            const download = current.steps[0];
            download.totalBytes = size;
            if (cached !== undefined) {
              estimate(cached);
              download.completedBytes = size;
              begin("start");
            }
          }));
          const adapter = "@openwork/sandbox-microsandbox";
          const load: () => Promise<typeof import("@openwork/sandbox-microsandbox")> = () => import(adapter);
          const { createMicrosandboxProvider } = await bounded("adapter", load());
          provider = createMicrosandboxProvider({ image, network: { egress: authority.egress }, mounts });
        }
        const existing = await bounded("find", provider.find({ idempotencyKey: key }));
        if (existing) {
          const tombstone = { provider, handle: existing, workspaceId, scope: authority.scope, fingerprint, generation, invalidated: true };
          entries.set(directory, tombstone);
          await bounded("destroyExisting", destroy(tombstone));
          entries.delete(directory);
        }
        const layers = new Map<number, number>();
        const onProgress = (event: SandboxCreateProgress) => {
          if (timedOut) return;
          if (event.kind === "startup") {
            begin("start");
            current.steps[1].completedBytes = event.completedBytes;
            if (event.totalBytes != null) current.steps[1].totalBytes = event.totalBytes;
            else delete current.steps[1].totalBytes;
          } else if (imageSource === "bundled") return;
          else if (event.kind === "complete") begin("start");
          else if (event.kind === "resolved" && event.totalDownloadBytes !== null) {
            current.imageBytes = event.totalDownloadBytes;
            current.steps[0].totalBytes = event.totalDownloadBytes;
          } else if (event.kind === "layerDownloadProgress" || event.kind === "layerDownloadComplete") {
            layers.set(event.layerIndex, event.downloadedBytes);
            current.steps[0].completedBytes = [...layers.values()].reduce((sum, n) => sum + n, 0);
          }
        };
        const creation = provider.create({
          idempotencyKey: key, image: provider.currentImage(),
          labels: { "openwork.sandbox.scope": authority.scope, "openwork.sandbox.mounts": fingerprint },
          env: {}, storage: [], exposePorts: [], resources: sandboxResources(), lifecycle: { autoStopMinutes: 15 },
        }, { timeoutMs: Math.min(OPERATION_TIMEOUT.timeoutMs, Math.max(1, timeoutMs - Math.round(performance.now() - attemptStarted))), onProgress });
        let handle: SandboxHandle;
        try { handle = await bounded("create", creation); }
        catch (error) {
          if (timedOut || sandboxErrorCode(error) === "timeout") {
            createNames.set(nameKey, sandboxName(authority.scope, "tools", randomUUID()));
            void creation.then(handle => destroy({ provider, handle })).catch(() => undefined);
          }
          throw error;
        }
        entry = { provider, handle, workspaceId, scope: authority.scope, fingerprint, generation };
        entries.set(directory, entry);
      } else estimate(true);
      cleanup = entry;
      begin("start");
      if (entry.handle.state === "stopped" || entry.handle.state === "archived") {
        await bounded("start", entry.provider.start(entry.handle, OPERATION_TIMEOUT));
      }
      if (entry.handle.state !== "running") entry.handle = await bounded("inspectReady", entry.provider.inspect(entry.handle));
      if (entry.handle.state !== "running") throw new Error("Sandbox not running");
      begin("folders");
      const probe = await bounded("folderExec", entry.provider.exec(entry.handle, {
        command: mounts.map((mount, i) => `test -d ${shellQuote(mount.guestPath)} || { echo ${i}; exit 1; }`).join("\n"),
        detach: false, timeoutMs: 5_000,
      }));
      if (await bounded("folderExit", probe.exitCode()) !== 0) {
        const index = Number((await bounded("folderLogs", probe.logs())).stdout.trim());
        throw new SandboxFolderError(mounts[index]?.guestPath ?? directory);
      }
      if (reason === "tool" || reason === "prompt" || preparing.has(directory)) {
        const verified = await bounded("finalAuthority", admission(computer, binding));
        if (!verified.enabled || verified.scope !== authority.scope) throw disabled();
        if (verified.mode !== mode) { mode = verified.mode; setMode(directory, mode); }
      }
      elapsed.folders = Math.round(performance.now() - activeSince);
      current.steps.forEach(item => { item.state = "done"; });
      current.state = "ready";
      current.readyAt = Date.now();
      current.lastPrepareMs = current.readyAt - (current.startedAt ?? current.readyAt);
      current.estimatedRemainingMs = null;
      durations = { ...durations, [warm ? "warm" : "cold"]: current.lastPrepareMs };
      void sandboxPreparationDurations.set(config, durationsKey, durations).catch(() => undefined);
      return entry;
    } catch (error) {
      fail(error);
      if (cleanup) {
        cleanup.invalidated = true;
        if (!timedOut) await bounded("cleanup", destroy(cleanup)).catch(() => undefined);
      }
      throw !binding && error instanceof Error && /Nothing ran on this computer\.$/.test(error.message) ? error : sandboxFailure(error, step);
    } finally {
      deps.onTiming?.(reason, operations);
      if (status) {
        if (step && elapsed[step] === undefined) elapsed[step] = Math.round(performance.now() - activeSince);
        const trigger = ["startup", "workspace-ready", "setting-enabled", "prompt", "tool", "folders-changed", "retry", "live-cold", "live-stopped", "live-app-restart"].includes(reason) ? reason : "requested";
        console.info("[openwork:sandbox] preparation " + JSON.stringify({ reason: trigger, warm, state: status.state, folderCount: status.folders.length, stepMs: elapsed, totalMs: Date.now() - (status.startedAt ?? Date.now()) }));
      }
    }
  }

  function schedule(directory: string, workspaceId: string, reason: string) {
    const existing = preparing.get(directory);
    if (existing) return existing;
    const current = statuses.get(directory);
    if (current && current.mode !== "off" && (current.state === "idle" || current.state === "failed" || current.state === "unsupported")) {
      const next = sandboxStatus(current.mode, imageSource);
      next.state = "preparing";
      next.startedAt = Date.now();
      next.lastPrepareMs = current.lastPrepareMs;
      next.imageBytes = current.imageBytes;
      statuses.set(directory, next);
    }
    const pending = serial(directory, () => prepareNow(directory, workspaceId, reason));
    preparing.set(directory, pending);
    void pending.finally(() => { if (preparing.get(directory) === pending) preparing.delete(directory); }).catch(() => undefined);
    return pending;
  }

  const unsubscribe = onRuntimeOpencodeConfigWrite((writtenConfig, workspaceId, snapshot) => {
    if (writtenConfig !== config || !isEngineGlobalRuntimeConfigId(workspaceId)) return;
    for (const [directory, epoch] of mountEpochs) {
      let fingerprint: string | undefined;
      try { fingerprint = sandboxMountFingerprintForWrite(directory, runtimeExternalDirectory(snapshot), config.readOnly, protectedMountPaths(config)); }
      catch {}
      if (fingerprint !== undefined && fingerprint === epoch.fingerprint) continue;
      epoch.generation++;
      epoch.fingerprint = fingerprint;
      folderNotices.add(directory);
      const project = config.workspaces.find(workspace => resolve(workspace.path) === directory);
      if (!project) continue;
      void serial(directory, async () => {
        const entry = entries.get(directory);
        if (entry && entry.generation === epoch.generation && entry.fingerprint === epoch.fingerprint) return;
        await prepareNow(directory, project.id, "folders-changed");
      }).catch(() => undefined);
    }
  });

  async function executeTool(directory: string, name: string, input: unknown, call?: SandboxToolCall, computer = false) {
    directory = resolve(directory);
    const workspaceId = workspace(directory).id;
    const binding = providers.get(workspaceId);
    const tool = SANDBOX_TOOL_NAMES.find(tool => tool === name);
    if (!tool) throw new Error("Unknown sandbox tool.");
    sandboxToolSchemas[tool].parse(input);
    if (closed) throw disabled();
    const prepare = () => prepareNow(directory, workspaceId, "tool", computer);
    const pending = computer ? undefined : schedule(directory, workspaceId, "tool");
    let dispatched = false;
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const budget = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { expired = true; reject(sandboxPreparationTimeout()); }, timeoutMs);
    });
    const command = serial(directory, async () => {
      if (expired) throw sandboxPreparationTimeout();
      let entry = await (pending && !consumed.has(pending) ? pending : prepare());
      if (pending) consumed.add(pending);
      const epoch = mountEpoch(directory);
      while (entry && (entry.generation !== epoch.generation || entry.fingerprint !== epoch.fingerprint)) {
        if (expired) throw sandboxPreparationTimeout();
        entry = await prepare();
      }
      if (closed || !entry || entry.workspaceId !== workspaceId || workspace(directory).id !== workspaceId) throw disabled();
      if (binding) {
        const fingerprint = sandboxMountFingerprint(await mountsFor(directory));
        const current = await admission(computer, binding);
        if (closed || !current.enabled || current.scope !== entry.scope || entry.generation !== epoch.generation
          || entry.fingerprint !== fingerprint || workspace(directory).id !== workspaceId) {
          entry.invalidated = true;
          await stop(directory);
          throw disabled();
        }
      }
      if (expired) throw sandboxPreparationTimeout();
      if (call?.signal?.aborted) throw new Error("The sandbox command was canceled. Nothing ran.");
      clearTimeout(timer);
      dispatched = true;
      const host = createSandboxToolHost({ provider: entry.provider, acquire: async () => entry.handle, cwd: sandboxWorkspace(directory) });
      const start = performance.now();
      const result = await host.execute(name, input, call);
      deps.onTiming?.("command", { dispatch: Math.round(performance.now() - start) });
      return folderNotices.delete(directory) ? { ...result, metadata: { ...result.metadata, sandboxRestarted: true, notice: "The sandbox restarted to pick up your folder changes. Files in your folders were kept; temporary files inside the sandbox were cleared." } } : result;
    });
    try { return await Promise.race([command, budget]); }
    catch (error) {
      if (dispatched && (binding || sandboxErrorCode(error))) {
        const outcome = call?.signal.aborted
          ? "OpenWork stopped waiting for the sandbox, but the operation may have partly run or already finished."
          : "OpenWork doesn't know how the sandbox operation ended. It may have finished.";
        throw new Error(`${outcome} Check the file or folder in the sandbox before running it again.`, { cause: error });
      }
      if (!dispatched && error instanceof Error && !/Nothing ran/.test(error.message)) throw new Error(`${error.message} Nothing ran.`, { cause: error });
      throw error;
    } finally { clearTimeout(timer); }
  }

  return {
    async status(directory: string): Promise<{ mode: "off" | "tools" | "only" }> {
      const [permission, local] = await Promise.all([access(), settings()]);
      if (local.forceSandbox || permission.hostDenied || permission.hostPolicyVerified === false) return { mode: "only" };
      const registered = config.workspaces.some(workspace => resolve(workspace.path) === resolve(directory));
      return { mode: registered && (local.useSandbox || permission.useRequired) && permission.enabled && !closed ? "tools" : "off" };
    },
    async settingsSnapshot(directory: string): Promise<SandboxStatusResponse> {
      if (!deps.access && !deps.settings) {
        const [local, applied] = await Promise.all([readSandboxSettings(config), readAppliedSandboxSettings(config)]);
        const policy = managedDesktopPolicy(config).sandboxSettingsSnapshot(local, applied);
        const mode = policy.effectiveForceSandbox ? "force" : policy.effectiveUseSandbox ? "use" : "off";
        const stored = this.snapshot(directory);
        if (mode === "off" || stored.mode === "off") return sandboxStatus(mode, imageSource);
        return { ...stored, mode };
      }
      return this.snapshot(directory);
    },
    snapshot(directory: string): SandboxStatusResponse {
      directory = resolve(directory);
      if (closed || !config.workspaces.some(project => resolve(project.path) === directory)) return sandboxStatus("off", imageSource);
      const stored = statuses.get(directory);
      if (!stored) return sandboxStatus("off", imageSource);
      const result = structuredClone(stored);
      if (result.startedAt !== null && result.estimatedRemainingMs !== null) {
        result.estimatedRemainingMs = Math.max(0, result.estimatedRemainingMs - (Date.now() - result.startedAt));
      }
      return result;
    },
    setMode(directory: string, mode: SandboxStatusResponse["mode"]) {
      setMode(resolve(directory), mode);
    },
    async refreshMode(directory: string) {
      const { mode } = await admission();
      setMode(resolve(directory), mode);
      return mode;
    },
    async prepare(directory: string, reason = "requested"): Promise<void> {
      directory = resolve(directory);
      const project = config.workspaces.find(project => resolve(project.path) === directory);
      if (!project || closed) return;
      await schedule(directory, project.id, reason).catch(() => undefined);
    },
    execute(directory: string, name: string, input: unknown, call?: SandboxToolCall) {
      return executeTool(directory, name, input, call);
    },
    executeComputerCall(directory: string, call: ComputerToolCall, options: SandboxToolCall) {
      return executeTool(directory, call.tool, call.input, options, true);
    },
    async close() {
      closed = true;
      unsubscribe();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          Promise.allSettled([...queues.values()]).then(() => Promise.allSettled([...entries.keys()].map(directory => stop(directory)))),
          new Promise<void>(resolve => { timer = setTimeout(resolve, 10_000); }),
        ]);
      } finally { clearTimeout(timer); }
    },
  };
}

const runtimes = new WeakMap<ServerConfig, ReturnType<typeof createLocalSandboxRuntime>>();

export function localSandboxRuntime(config: ServerConfig) {
  let runtime = runtimes.get(config);
  if (!runtime) {
    runtime = createLocalSandboxRuntime(config);
    runtimes.set(config, runtime);
  }
  return runtime;
}

export async function closeLocalSandboxRuntime(config: ServerConfig) {
  const runtime = runtimes.get(config);
  if (!runtime) return;
  await runtime.close();
  runtimes.delete(config);
}
