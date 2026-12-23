import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { computerSharingUpdateSchema, type ComputerSharingState } from "@openwork/types/computer-sharing";
import { z } from "zod";
import { computerRunnerAccessResponseSchema, type ComputerAccessReport, type ComputerRunnerAccessResponse } from "@openwork/types/den/computers";
import { managedDesktopPolicy } from "../managed-desktop-policy.js";
import { checkSandboxPlatform, sandboxFailure } from "../sandbox-preparation.js";
import { externalFetch } from "../server-fetch.js";
import type { ServerConfig } from "../types.js";
import { createIncomingRunner, runnerBackoff, RUNNER_ACCESS_CAPABILITY_RECHECK_MS, RUNNER_FEATURE_RECHECK_MS } from "./incoming-runner.js";
import { createIncomingSandbox } from "./incoming-sandbox.js";
import { getRunnerCredential, setRunnerCredential, type RunnerCredential } from "./runner-credential.js";
import { createRunnerDen, RunnerDenError } from "./runner-den.js";
import { ComputerSharingSettingsError, conflictsWithCloudWorkspace, incomingFolderGrant, isCloudChatSource, readComputerSharingSettings, saveCloudChatOptIn, saveComputerSharingSettings, validateComputerSharingSettings } from "./sharing-settings.js";

const runnerClaimsSchema = z.object({ v: z.literal(2), a: z.string(), o: z.string().min(1), m: z.string().min(1), r: z.string().min(1), e: z.number().int() });
function runnerClaims(credential: RunnerCredential) {
  const [payload, signature, extra] = credential.token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  try {
    const claims = runnerClaimsSchema.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    return claims.a === credential.baseUrl && claims.e > Date.now() ? claims : null;
  } catch { return null; }
}

export function createComputerSharing(config: ServerConfig, {
  fetch = externalFetch, platform = checkSandboxPlatform,
  signedIn = () => managedDesktopPolicy(config).hasDenSession(),
  allowed = async () => (await managedDesktopPolicy(config).localSandboxAccess()).enabled,
  cachedAllowed = () => managedDesktopPolicy(config).cachedLocalSandboxAllowed(),
  verifyMember = (baseUrl: string, organizationId: string, memberId: string) => managedDesktopPolicy(config).verifyComputerSharingMember(baseUrl, organizationId, memberId),
  pause = (ms: number, signal: AbortSignal): Promise<void> => delay(ms, undefined, { signal, ref: false }),
} = {}) {
  let credential: RunnerCredential | null = null;
  let authority = new AbortController();
  let closed = false;
  let offUntil = 0;
  let revision = 0;
  let sync: ComputerSharingState["sync"] = "pending";
  type VerifiedScope = { identity: NonNullable<ComputerSharingState["cloudChatScope"]>; current(): boolean };
  let access: { expires: number; value: Promise<ComputerRunnerAccessResponse | null> } | undefined;
  let scopedAccess: { access: Promise<ComputerRunnerAccessResponse | null>; result: Promise<VerifiedScope | null> } | undefined;
  let retry: AbortController | undefined;
  let reporting = Promise.resolve();
  const available = async (policy: () => boolean | Promise<boolean>): Promise<ComputerSharingState["availability"]> => {
    try { await platform(); }
    catch (error) {
      const { detail } = sandboxFailure(error);
      return detail.code === "virtualization_unavailable"
        ? { state: "unavailable", reason: "virtualization_unavailable", message: "This computer can't start the sandbox without virtualization enabled." }
        : { state: "unavailable", reason: "unsupported_platform", message: "Running code from your other computers needs the OpenWork sandbox, which needs a Mac with Apple silicon or Linux with KVM." };
    }
    if (!signedIn() || !credential || closed) return { state: "unavailable", reason: "signed_out", message: "Connect this computer to your organization before it can take work." };
    if (!await policy()) return { state: "unavailable", reason: "organization_policy", message: "Your organization needs to allow the OpenWork sandbox before this computer can take work." };
    if (offUntil > Date.now()) return { state: "unavailable", reason: "feature_off", message: "Running work on other computers is turned off for your organization." };
    return { state: "available" };
  };
  const verifiedAvailability = () => available(() => allowed().catch(() => false));
  const admission = async () => (await verifiedAvailability()).state === "available";
  async function scopeFor(current: RunnerCredential | null) {
    if (!current || current !== credential || current !== getRunnerCredential(config) || !signedIn()) return null;
    const claims = runnerClaims(current);
    if (!claims) return null;
    const report = readAccess();
    if (scopedAccess?.access !== report) {
      const signal = authority.signal;
      const result = (async () => {
        if (!await report || signal.aborted) return null;
        const stillMember = await verifyMember(current.baseUrl, claims.o, claims.m);
        if (!stillMember) return null;
        const { principalId } = stillMember;
        return {
          identity: {
            key: createHash("sha256").update(JSON.stringify([claims.a, claims.o, claims.m, principalId, claims.r])).digest("hex"),
            baseUrl: current.baseUrl, organizationId: claims.o, principalId,
          },
          current: () => !signal.aborted && current === getRunnerCredential(config) && signedIn() && claims.e > Date.now() && stillMember.current(),
        };
      })().catch(() => null);
      scopedAccess = { access: report, result };
    }
    const scope = await scopedAccess.result;
    return scope?.current() ? scope : null;
  }
  async function settings(current: RunnerCredential | null) {
    const scope = await scopeFor(current);
    const value = await readComputerSharingSettings(config, scope?.identity.key);
    return { scope: scope?.current() ? scope : null, value: scope?.current() ? value : { ...value, sources: value.sources.filter(source => !isCloudChatSource(source)) } };
  }
  function featureOff(current: RunnerCredential) {
    if (current === credential) offUntil = Date.now() + RUNNER_FEATURE_RECHECK_MS;
  }
  function rejected(current: RunnerCredential) {
    if (getRunnerCredential(config) !== current) return;
    setRunnerCredential(config, null);
    refreshIdentity();
  }
  const sandbox = createIncomingSandbox(config, { admit: admission });
  const runner = createIncomingRunner({ sandbox, settings: async current => {
    const { value, scope } = await settings(current);
    return { ...value, workspaceKey: scope?.identity.key };
  }, available: admission, rejected, featureOff, fetch });

  function scheduleReport() {
    const current = credential;
    const signal = authority.signal;
    const generation = ++revision;
    sync = "pending";
    access = undefined;
    retry?.abort();
    if (!current || closed) return;
    const request = createRunnerDen(current, fetch);
    const backoff = retry = new AbortController();
    const isCurrent = () => !signal.aborted && generation === revision;
    async function report(attempt: number): Promise<void> {
      if (!current || !isCurrent()) return;
      let wait = runnerBackoff(attempt);
      try {
        const { value, scope } = await settings(current);
        if (!isCurrent() || current !== getRunnerCredential(config)) return;
        const sources = scope?.current() ? value.sources : value.sources.filter(source => !isCloudChatSource(source));
        const grants = sources.flatMap(source => {
          const grant = incomingFolderGrant(value.folders, isCloudChatSource(source));
          return grant ? [{ source, ...grant }] : [];
        });
        const body: ComputerAccessReport = value.enabled ? { choice: "allow", grants } : { choice: "off", grants: [] };
        const result = await request("/v1/computer-runners/access", signal, { method: "PUT", body });
        if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true) throw new Error("Invalid access report reply");
        if (isCurrent()) { sync = "synced"; offUntil = 0; access = undefined; }
        return;
      } catch (error) {
        if (!isCurrent()) return;
        if (error instanceof RunnerDenError && error.credentialRejected) { rejected(current); return; }
        if (error instanceof RunnerDenError && error.featureOff) { featureOff(current); wait = RUNNER_FEATURE_RECHECK_MS; }
        const capabilityRequired = error instanceof RunnerDenError && error.capabilityRequired;
        if (capabilityRequired) wait = RUNNER_ACCESS_CAPABILITY_RECHECK_MS;
        sync = capabilityRequired ? "pending" : "failed";
      }
      void pause(wait, backoff.signal).then(() => enqueue(attempt + 1)).catch(() => undefined);
    }
    function enqueue(attempt: number) { reporting = reporting.then(() => report(attempt)).catch(() => undefined); }
    enqueue(0);
  }

  function refreshIdentity() {
    if (closed) return;
    const latest = getRunnerCredential(config);
    if (latest === credential) {
      if (latest) scheduleReport();
      return;
    }
    authority.abort();
    authority = new AbortController();
    credential = latest;
    offUntil = 0;
    runner.update(credential);
    scheduleReport();
  }

  function readAccess() {
    const current = credential;
    const signal = authority.signal;
    if (!current || !signedIn() || offUntil > Date.now()) return Promise.resolve(null);
    if (access && access.expires > Date.now()) return access.value;
    const value = createRunnerDen(current, fetch)("/v1/computer-runners/access", signal).then(payload => {
      const result = computerRunnerAccessResponseSchema.parse(payload);
      return signal.aborted ? null : result;
    }).catch(error => {
      if (!signal.aborted && error instanceof RunnerDenError) {
        if (error.featureOff) featureOff(current);
        if (error.credentialRejected) rejected(current);
      }
      return null;
    });
    access = { value, expires: Date.now() + 15_000 };
    return value;
  }

  async function state(): Promise<ComputerSharingState> {
    const [{ value, scope }, report] = await Promise.all([settings(credential), readAccess()]);
    const availability = await verifiedAvailability();
    const cloudChatScope = scope?.current() ? scope.identity : undefined;
    return {
      settings: cloudChatScope ? value : { ...value, sources: value.sources.filter(source => !isCloudChatSource(source)) },
      ...(cloudChatScope ? { cloudChatScope } : {}), availability, organizationAllows: report?.organizationAllows ?? null,
      revokedSources: report?.grants.flatMap(({ source, revokedAt }) => revokedAt && (!isCloudChatSource(source) || cloudChatScope && value.sources.some(isCloudChatSource)) ? [{ source, revokedAt }] : []) ?? [], sync,
    };
  }

  refreshIdentity();
  return {
    state, refreshIdentity,
    availability: () => available(cachedAllowed),
    updateCredential(value: RunnerCredential | null) {
      if (credential?.baseUrl === value?.baseUrl && credential?.token === value?.token) return;
      setRunnerCredential(config, value);
      refreshIdentity();
    },
    async updateSettings(input: unknown) {
      const parsed = computerSharingUpdateSchema.safeParse(input);
      if (!parsed.success) throw new ComputerSharingSettingsError("Choose existing folders and list each folder and source only once.");
      const { cloudChatScope, ...next } = parsed.data;
      const scope = cloudChatScope ? await scopeFor(credential) : null;
      const value = await validateComputerSharingSettings(config, next);
      if (cloudChatScope && (!scope?.current() || scope.identity.key !== cloudChatScope)) {
        throw new ComputerSharingSettingsError("The signed-in computer changed. Refresh Devices and try again.");
      }
      if (value.enabled && value.folders.some(({ path }) => conflictsWithCloudWorkspace(path))) {
        const cloudEnabled = scope ? value.sources.some(isCloudChatSource) : (await settings(credential)).value.sources.some(isCloudChatSource);
        if (cloudEnabled) throw new ComputerSharingSettingsError("Cloud chats reserve /shared for sandbox files. Choose a folder outside /shared or turn off Cloud chats sharing.");
      }
      if (scope) await saveCloudChatOptIn(config, scope.identity.key, value);
      await saveComputerSharingSettings(config, value);
      runner.update(credential);
      scheduleReport();
      return state();
    },
    async close() {
      closed = true;
      authority.abort();
      retry?.abort();
      runner.close();
      setRunnerCredential(config, null);
      credential = null;
      await sandbox.close();
    },
  };
}

const services = new WeakMap<ServerConfig, ReturnType<typeof createComputerSharing>>();
export function computerSharing(config: ServerConfig) {
  const existing = services.get(config);
  if (existing) return existing;
  const service = createComputerSharing(config);
  services.set(config, service);
  return service;
}
export async function closeComputerSharing(config: ServerConfig) {
  await services.get(config)?.close();
  services.delete(config);
}
