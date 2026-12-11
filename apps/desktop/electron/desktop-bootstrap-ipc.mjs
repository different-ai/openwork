import { isDeterministicApiOrigin } from "./enterprise-activation-confirm.mjs";

const MAX_RUNTIME_CONFIG_BYTES = 64 * 1024;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseActivationUrl(value, isDevMode) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!/^https?:\/\/[^/]/i.test(raw) || /[\s\\?#]/.test(raw)) return null;
  // URL strips empty userinfo, so also check the raw authority.
  if (raw.split("/")[2]?.includes("@")) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    if (url.protocol === "https:") return url;
    return isDevMode === true && url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)
      ? url
      : null;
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
    if (bytes > MAX_RUNTIME_CONFIG_BYTES) return null;
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
}

function isSiblingApiOrigin(api, web) {
  const labels = web.hostname.split(".");
  return web.protocol === "https:" && api.protocol === web.protocol && api.port === web.port
    && labels.length >= 3 && labels.every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))
    && api.hostname === `api-${web.hostname}`;
}

function sameServerApiSetting(previous, requested, previousOrigin, web, isDevMode) {
  // The saved base and any existing activation must agree on the server.
  // In particular, an earlier settings write can already have moved baseUrl.
  if (parseActivationUrl(previous.baseUrl, isDevMode)?.origin !== web.origin
    || (previous.enterpriseActivation && previousOrigin !== web.origin)) return null;

  if (parseActivationUrl(previous.apiBaseUrl, isDevMode)) return previous.apiBaseUrl.trim();
  const api = parseActivationUrl(requested?.apiBaseUrl, isDevMode);
  return api && (api.origin === web.origin || isDeterministicApiOrigin(api, web) || isSiblingApiOrigin(api, web))
    ? requested.apiBaseUrl.trim()
    : null;
}

async function resolveSplitApiOrigin(web, fetcher, isDevMode, timeoutMs) {
  const controller = new AbortController();
  const { signal } = controller;
  /** @type {ReadableStreamDefaultReader<Uint8Array> | undefined} */
  let reader;
  /** @type {ReturnType<typeof setTimeout>} */
  let timer;
  /** @type {Promise<null>} */
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve(null);
      controller.abort();
    }, timeoutMs);
  });
  const fetchConfig = async () => {
    const response = await fetcher(`${web.origin}/api/runtime-config`, {
      method: "GET",
      headers: { Accept: "application/json" },
      redirect: "error",
      credentials: "omit",
      signal,
    });
    if (signal.aborted || response.redirected || !response.ok || !response.body) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    reader = response.body.getReader();
    const config = await readRuntimeConfig(reader, signal);
    const api = parseActivationUrl(config?.denApiUrl, isDevMode);
    return api && api.origin !== web.origin ? api : null;
  };
  try {
    // Do not rely on the transport or the stream to reject when aborted.
    return await Promise.race([fetchConfig(), deadline]);
  } catch {
    // Same-origin activation is still valid if runtime config is unavailable.
    return null;
  } finally {
    clearTimeout(timer);
    if (reader) {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

export function createDesktopBootstrapSetter({
  store, fetcher, distribution, now, isDevMode, onActivated, desktopActivationRequired, confirmActivation,
  runtimeConfigTimeoutMs = 3_000,
}) {
  let queue = Promise.resolve();
  const BACKFILL_RETRY_MS = 10 * 60_000;
  const lastBackfillAttempt = new Map();
  function runExclusive(fn) {
    const operation = queue.then(() => fn());
    queue = operation.then(() => {}, () => {});
    return operation;
  }

  function setDesktopBootstrapConfig(requested = {}) {
    return runExclusive(async () => {
      const previous = store.readDesktopBootstrapConfigSync();
      const activationRequired = desktopActivationRequired(distribution, previous);
      // A locked installation cannot disable the activation requirement over IPC.
      let requireActivation = requested?.requireActivation;
      if (activationRequired && requireActivation === false) requireActivation = true;
      if (typeof requireActivation !== "boolean") requireActivation = previous.requireActivation;
      const guarded = typeof requireActivation === "boolean" ? { ...requested, requireActivation } : requested;

      const web = parseActivationUrl(requested?.enterpriseActivation?.denBaseUrl, isDevMode);
      const existing = previous.enterpriseActivation;
      const previousDenBaseUrl = existing?.denBaseUrl;
      const previousWeb = previousDenBaseUrl ? URL.parse(previousDenBaseUrl) : null;
      const previousOrigin = previousWeb?.protocol === "https:" || previousWeb?.protocol === "http:"
        ? previousWeb.origin
        : null;
      const requestedOrigin = parseActivationUrl(requested?.baseUrl, isDevMode)?.origin;
      const bind = web && requestedOrigin === web.origin
        && (activationRequired || (existing && previousOrigin !== web.origin));
      const lastAttempt = previousOrigin ? lastBackfillAttempt.get(previousOrigin) : undefined;
      const backfill = !activationRequired && web && existing && !existing.denApiBaseUrl && previousOrigin === web.origin
        && requestedOrigin === web.origin
        && (lastAttempt === undefined || now().getTime() - lastAttempt >= BACKFILL_RETRY_MS);
      const previousSnapshot = JSON.stringify(previous);
      const changedSinceRead = (current) => JSON.stringify(current) !== previousSnapshot;

      if (web && (bind || backfill)) {
        const activatedAt = bind ? now().toISOString() : null;
        if (backfill) lastBackfillAttempt.set(web.origin, now().getTime());
        const api = await resolveSplitApiOrigin(web, fetcher, isDevMode, runtimeConfigTimeoutMs);
        const siblingApiOrigin = api && isSiblingApiOrigin(api, web) ? api.origin : null;
        const denApiBaseUrl = api && isDeterministicApiOrigin(api, web) ? api.origin : siblingApiOrigin;
        const current = store.readDesktopBootstrapConfigSync();
        if (changedSinceRead(current)) return current;

        if (bind) {
          const confirmed = await confirmActivation({
            origin: web.origin,
            previousOrigin: activationRequired ? null : previousOrigin,
            ...(siblingApiOrigin ? { apiOrigin: siblingApiOrigin, requireInteractive: true } : {}),
          });
          if (!confirmed) {
            throw Object.assign(new Error("Activation was cancelled."), { code: "activation_declined" });
          }
          const latest = store.readDesktopBootstrapConfigSync();
          if (changedSinceRead(latest)) return latest;
          // A routing setting is not an activation binding. Never carry it across a server switch.
          const apiBaseUrl = denApiBaseUrl ?? sameServerApiSetting(previous, guarded, previousOrigin, web, isDevMode);
          const next = await store.setDesktopBootstrapConfig({ ...guarded, apiBaseUrl }, {
            activatedAt,
            denBaseUrl: web.origin,
            ...(denApiBaseUrl ? { denApiBaseUrl } : {}),
          });
          if (activationRequired && !desktopActivationRequired(distribution, next)) await onActivated(next);
          return next;
        }

        if (backfill && denApiBaseUrl) {
          if (siblingApiOrigin) {
            const confirmed = await confirmActivation({
              origin: web.origin,
              apiOrigin: siblingApiOrigin,
              previousOrigin: web.origin,
              requireInteractive: true,
            });
            // Start the retry window after the dialog, which may stay open for a while.
            lastBackfillAttempt.set(web.origin, now().getTime());
            const latest = store.readDesktopBootstrapConfigSync();
            if (!confirmed || changedSinceRead(latest)) return latest;
          }
          const config = siblingApiOrigin ? { ...guarded, apiBaseUrl: siblingApiOrigin } : guarded;
          const next = await store.setDesktopBootstrapConfig(config, { ...existing, denApiBaseUrl });
          lastBackfillAttempt.delete(web.origin);
          return next;
        }
      }
      const boundApi = parseActivationUrl(existing?.denApiBaseUrl, isDevMode);
      // A queued save may predate confirmation. Keep the confirmed sibling
      // routing on saves for that web origin, but never carry it to another server.
      if (previousWeb && requestedOrigin === previousOrigin && boundApi && isSiblingApiOrigin(boundApi, previousWeb)) {
        return store.setDesktopBootstrapConfig({ ...guarded, apiBaseUrl: boundApi.origin });
      }
      return store.setDesktopBootstrapConfig(guarded);
    });
  }
  setDesktopBootstrapConfig.runExclusive = runExclusive;
  return setDesktopBootstrapConfig;
}
