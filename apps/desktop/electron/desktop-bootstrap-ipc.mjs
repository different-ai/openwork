import { randomUUID } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { ACTIVATION_CONFIRM_UNAVAILABLE_MESSAGE } from "./enterprise-activation-confirm.mjs";

// Leave a minute of margin above the 15-minute sign-in lifetime.
const APPROVAL_TTL_MS = 16 * 60_000;
const DESKTOP_CONFIRMATION_REQUIRED_MESSAGE = "OpenWork Enterprise needs to trust this server before remote sign-in. Open OpenWork on that computer, confirm the server addresses, then run `openwork login` again.";
const MAX_RUNTIME_CONFIG_BYTES = 64 * 1024;
const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");
const blocked = new BlockList();
blocked.addSubnet("0.0.0.0", 8, "ipv4");
blocked.addSubnet("169.254.0.0", 16, "ipv4");
blocked.addAddress("100.100.100.200", "ipv4");
blocked.addAddress("::", "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addAddress("fd00:ec2::254", "ipv6");

function parseActivationUrl(value, isDevMode) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw) || /[\s\\?#]/.test(raw)) return null;
  // URL strips empty userinfo, so also check the raw authority.
  if (raw.split("/")[2]?.includes("@")) return null;
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    const family = isIP(host) === 6 ? "ipv6" : "ipv4";
    const local = host === "localhost" || (isIP(host) && loopback.check(host, family));
    if (url.username || url.password || (isIP(host) && blocked.check(host, family))) return null;
    if (local && isDevMode !== true) return null;
    if (url.protocol === "https:") return url;
    return isDevMode === true && url.protocol === "http:" && local ? url : null;
  } catch {
    return null;
  }
}

/** @param {ReadableStreamDefaultReader<Uint8Array>} reader @param {AbortSignal} signal */
async function readRuntimeConfig(reader, signal) {
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    signal.throwIfAborted();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_RUNTIME_CONFIG_BYTES) throw new Error("Runtime config exceeds size limit");
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

function activationApiBase(value, webOrigin, isDevMode) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (raw === "/api/den" || raw === "/api/den/") return `${webOrigin}/api/den`;
  const api = parseActivationUrl(raw, isDevMode);
  if (!api) return null;
  if (/^https?:\/\/[^/?#]+\/?$/i.test(raw)) return api.origin;
  if (api.origin === webOrigin && /^https?:\/\/[^/?#]+\/api\/den\/?$/.test(raw)) return `${webOrigin}/api/den`;
  return null;
}

function approvedTarget(webOrigin, apiBaseUrl, details) {
  const apiOrigin = new URL(apiBaseUrl).origin;
  return { status: "approved", webOrigin, apiOrigin, ...(apiOrigin !== apiBaseUrl ? { apiBaseUrl } : {}), ...details };
}

/**
 * @typedef {{ status: "resolved", apiBaseUrl: string }
 *   | { status: "unavailable", reason: string } | { status: "invalid", reason: string }} ApiDiscovery
 */
/** @returns {Promise<ApiDiscovery>} */
async function discoverApiOrigin(web, fetcher, isDevMode, timeoutMs) {
  const controller = new AbortController();
  const { signal } = controller;
  /** @type {ReadableStreamDefaultReader<Uint8Array> | undefined} */
  let reader;
  /** @type {ReturnType<typeof setTimeout>} */
  let timer;
  const unavailable = /** @type {const} */ ({ status: "unavailable", reason: "runtime_config_unavailable" });
  /** @type {Promise<ApiDiscovery>} */
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => { resolve(unavailable); controller.abort(); }, timeoutMs);
  });
  /** @returns {Promise<ApiDiscovery>} */
  const fetchConfig = async () => {
    const response = await fetcher(`${web.origin}/api/runtime-config`, {
      method: "GET", headers: { Accept: "application/json" },
      redirect: "error", credentials: "omit", signal,
    });
    if (signal.aborted || !response.ok || response.redirected || !response.body) {
      void response.body?.cancel().catch(() => {});
      return unavailable;
    }
    reader = response.body.getReader();
    const config = await readRuntimeConfig(reader, signal);
    const apiBaseUrl = activationApiBase(config?.denApiUrl, web.origin, isDevMode);
    return apiBaseUrl ? { status: "resolved", apiBaseUrl } : { status: "invalid", reason: "invalid_api_origin" };
  };
  try {
    return await Promise.race([fetchConfig(), deadline]);
  } catch (error) {
    return error instanceof SyntaxError || error?.message === "Runtime config exceeds size limit"
      ? { status: "invalid", reason: "invalid_runtime_config" }
      : unavailable;
  } finally {
    clearTimeout(timer);
    if (reader) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

function activationKey(config) {
  const activation = config.enterpriseActivation;
  return `${activation?.denBaseUrl ?? ""}|${activation?.denApiBaseUrl ?? ""}|${activation?.activatedAt ?? ""}`;
}

function confirmationContext(previous, webOrigin, apiOrigin, isDevMode) {
  const existing = previous.enterpriseActivation;
  const previousOrigin = parseActivationUrl(existing?.denBaseUrl, isDevMode)?.origin ?? null;
  const previousApiBase = previousOrigin && activationApiBase(existing?.denApiBaseUrl, previousOrigin, isDevMode);
  const reason = !existing ? "initial" : previousOrigin !== webOrigin ? "server_switch"
    : !previousApiBase ? "api_backfill" : "api_change";
  return { origin: webOrigin, apiOrigin: apiOrigin !== webOrigin ? apiOrigin : null,
    previousOrigin, previousApiOrigin: previousApiBase, reason };
}

export function createDesktopBootstrapSetter({
  store, fetcher, distribution, now, isDevMode, onActivated, desktopActivationRequired, confirmActivation,
  runtimeConfigTimeoutMs = 3_000,
}) {
  let queue = Promise.resolve();
  // Unlike pre-approvals, declined pairs survive ordinary writes and resets
  // for the lifetime of this main process.
  const declinedPairs = new Set();
  const preApprovals = new Map();
  let generation = 0;
  function clearPreApprovals() { preApprovals.clear(); generation++; }
  function runExclusive(fn) {
    const operation = queue.then(() => fn());
    queue = operation.then(() => {}, () => {});
    return operation;
  }
  function failure(status, reason, webOrigin = "") {
    const message = reason === "invalid_web_origin" ? "Enter a valid OpenWork server address."
      : reason === "activation_not_required" ? "This OpenWork app doesn't use Enterprise activation. Sign in normally."
      : reason === "confirmation_unavailable" ? ACTIVATION_CONFIRM_UNAVAILABLE_MESSAGE
      : reason === "approval_expired" ? "Sign-in took too long. Start sign-in again."
      : reason === "approval_invalid" || reason === "bootstrap_changed"
        ? "OpenWork couldn't confirm this sign-in. Start sign-in again."
        : status === "invalid" ? `${webOrigin} sent server settings OpenWork can't use. Contact your IT team.`
          : `Couldn't verify server settings for ${webOrigin}. Check your network or VPN and try again.`;
    return { status, reason, message };
  }
  async function confirmTarget(previous, webOrigin, apiOrigin) {
    const pair = JSON.stringify([webOrigin, apiOrigin]);
    if (declinedPairs.has(pair)) return { status: "declined" };
    const result = await confirmActivation(confirmationContext(previous, webOrigin, apiOrigin, isDevMode));
    if (result.status === "declined") declinedPairs.add(pair);
    return result;
  }
  async function write(config, ...activation) {
    clearPreApprovals();
    return store.setDesktopBootstrapConfig(config, ...activation);
  }

  /** @param {{ baseUrl?: string, allowPrompt?: boolean }} input */
  function resolveEnterpriseActivationTarget({ baseUrl, allowPrompt = true } = {}) {
    return runExclusive(async () => {
      if (allowPrompt) clearPreApprovals();
      const web = parseActivationUrl(baseUrl, isDevMode);
      if (!web) return failure("invalid", "invalid_web_origin");
      const previous = store.readDesktopBootstrapConfigSync();
      if (distribution.flavor !== "enterprise" && !desktopActivationRequired(distribution, previous)) {
        return failure("invalid", "activation_not_required", web.origin);
      }
      const snapshot = JSON.stringify(previous);
      const startedGeneration = generation;
      const unchanged = () => generation === startedGeneration
        && JSON.stringify(store.readDesktopBootstrapConfigSync()) === snapshot;
      const discovery = await discoverApiOrigin(web, fetcher, isDevMode, runtimeConfigTimeoutMs);
      if (!unchanged()) return failure("unavailable", "bootstrap_changed", web.origin);
      const existing = previous.enterpriseActivation;
      const existingApiBase = existing?.activatedAt && parseActivationUrl(existing.denBaseUrl, isDevMode)?.origin === web.origin
        ? activationApiBase(existing.denApiBaseUrl, web.origin, isDevMode) : null;
      if (discovery.status === "unavailable" || discovery.status === "invalid") {
        if (existingApiBase) {
          return approvedTarget(web.origin, existingApiBase, { alreadyBound: true });
        }
        return failure(discovery.status, discovery.reason, web.origin);
      }
      const apiBaseUrl = discovery.apiBaseUrl;
      if (existingApiBase === apiBaseUrl) {
        return approvedTarget(web.origin, apiBaseUrl, { alreadyBound: true });
      }
      if (!allowPrompt) {
        return { status: "confirmation_required", reason: "desktop_confirmation_required", webOrigin: web.origin,
          apiOrigin: new URL(apiBaseUrl).origin, message: DESKTOP_CONFIRMATION_REQUIRED_MESSAGE };
      }
      const result = await confirmTarget(previous, web.origin, apiBaseUrl);
      if (result.status === "declined") return { status: "declined", webOrigin: web.origin, apiOrigin: new URL(apiBaseUrl).origin };
      if (result.status !== "approved") return failure("unavailable", "confirmation_unavailable", web.origin);
      if (!unchanged()) return failure("unavailable", "bootstrap_changed", web.origin);
      const approvalToken = randomUUID();
      preApprovals.set(approvalToken, { webOrigin: web.origin, apiBaseUrl,
        previousActivationKey: activationKey(previous), expiresAt: now().getTime() + APPROVAL_TTL_MS });
      return approvedTarget(web.origin, apiBaseUrl, { approvalToken });
    });
  }

  /** @param {Partial<import("@openwork/types/desktop-ipc").DesktopBootstrapConfig> & { enterpriseApprovalToken?: string }} requested */
  function setDesktopBootstrapConfig(requested = {}) {
    return runExclusive(async () => {
      const previous = store.readDesktopBootstrapConfigSync();
      const activationRequired = desktopActivationRequired(distribution, previous);
      let requireActivation = requested?.requireActivation;
      if (activationRequired && requireActivation === false) requireActivation = true;
      if (typeof requireActivation !== "boolean") requireActivation = previous.requireActivation;
      const guarded = { ...requested, ...(typeof requireActivation === "boolean" ? { requireActivation } : {}) };
      // The token is a one-use IPC capability, never persisted as a setting.
      delete guarded.enterpriseApprovalToken;
      const web = parseActivationUrl(requested?.enterpriseActivation?.denBaseUrl, isDevMode);
      const existing = previous.enterpriseActivation;
      const previousOrigin = parseActivationUrl(existing?.denBaseUrl, isDevMode)?.origin ?? null;
      const previousApiBase = previousOrigin && activationApiBase(existing?.denApiBaseUrl, previousOrigin, isDevMode);
      const requestedApi = requested?.enterpriseActivation?.denApiBaseUrl;
      const aligned = web && parseActivationUrl(requested?.baseUrl, isDevMode)?.origin === web.origin;
      const bind = Boolean(aligned && (activationRequired || (existing && previousOrigin !== web.origin)
        || requested?.enterpriseApprovalToken
        || (previousApiBase && requestedApi && activationApiBase(requestedApi, previousOrigin, isDevMode) !== previousApiBase)));
      const entry = preApprovals.get(requested?.enterpriseApprovalToken);
      if (requested?.enterpriseApprovalToken) {
        const expired = entry && entry.expiresAt <= now().getTime();
        if (!bind || !entry || expired || entry.webOrigin !== web.origin
          || entry.previousActivationKey !== activationKey(previous)
          || (requestedApi !== undefined && requestedApi !== entry.apiBaseUrl)) {
          clearPreApprovals();
          throw Object.assign(new Error(failure("unavailable", expired ? "approval_expired" : "approval_invalid").message),
            { code: "activation_unavailable" });
        }
      }
      if (activationRequired && requested?.enterpriseActivation && !web) {
        throw Object.assign(new Error(failure("invalid", "invalid_web_origin").message), { code: "activation_invalid" });
      }
      // A legacy seat can backfill only after explicit resolution grants a token.
      const backfill = entry && existing?.activatedAt && previousOrigin === web?.origin && !previousApiBase;
      const snapshot = JSON.stringify(previous);
      const startedGeneration = generation;
      const unchanged = () => generation === startedGeneration
        && JSON.stringify(store.readDesktopBootstrapConfigSync()) === snapshot;

      if (web && bind) {
        let apiBaseUrl = entry?.apiBaseUrl;
        if (!entry) {
          const discovery = await discoverApiOrigin(web, fetcher, isDevMode, runtimeConfigTimeoutMs);
          if (!unchanged()) return store.readDesktopBootstrapConfigSync();
          if (discovery.status === "unavailable" || discovery.status === "invalid") {
            throw Object.assign(new Error(failure(discovery.status, discovery.reason, web.origin).message),
              { code: `activation_${discovery.status}` });
          }
          apiBaseUrl = discovery.apiBaseUrl;
          if (previousOrigin === web.origin && previousApiBase === apiBaseUrl) {
            return write({ ...guarded, apiBaseUrl });
          }
          const result = await confirmTarget(previous, web.origin, apiBaseUrl);
          if (result.status !== "approved") {
            throw Object.assign(new Error(result.status === "declined" ? "Activation was cancelled."
              : failure("unavailable", "confirmation_unavailable", web.origin).message), { code: `activation_${result.status}` });
          }
          if (!unchanged()) return store.readDesktopBootstrapConfigSync();
        }
        const next = await write({ ...guarded, apiBaseUrl }, {
          activatedAt: backfill ? existing.activatedAt : now().toISOString(),
          denBaseUrl: web.origin, denApiBaseUrl: apiBaseUrl,
        });
        if (activationRequired && !desktopActivationRequired(distribution, next)) await onActivated(next);
        return next;
      }
      return write(guarded);
    });
  }
  setDesktopBootstrapConfig.runExclusive = runExclusive;
  setDesktopBootstrapConfig.clearPreApprovals = clearPreApprovals;
  setDesktopBootstrapConfig.resolveEnterpriseActivationTarget = resolveEnterpriseActivationTarget;
  return setDesktopBootstrapConfig;
}
