const MAX_RUNTIME_CONFIG_BYTES = 64 * 1024;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseActivationUrl(value, isDevMode) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw) || /[\s\\?#]/.test(raw)) return null;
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
      signal,
    });
    if (signal.aborted || !response.ok || !response.body) {
      void response.body?.cancel().catch(() => {});
      return null;
    }
    reader = response.body.getReader();
    const config = await readRuntimeConfig(reader, signal);
    const api = parseActivationUrl(config?.denApiUrl, isDevMode);
    if (!api || api.origin === web.origin) return null;
    // Preserve the scheme and port; only the deterministic API subdomain is eligible.
    return api.hostname === `api.${web.hostname}` && api.protocol === web.protocol && api.port === web.port
      ? api.origin
      : null;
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
  store, fetcher, distribution, now, isDevMode, onActivated, desktopActivationRequired, runtimeConfigTimeoutMs = 3_000,
}) {
  const attemptedBackfillOrigins = new Set();
  // A second renderer write must observe any activation or backfill persisted by the first.
  let queue = Promise.resolve();
  return function setDesktopBootstrapConfig(requested = {}) {
    const write = queue.then(async () => {
      const previous = store.readDesktopBootstrapConfigSync();
      const activationRequired = desktopActivationRequired(distribution, previous);
      // A locked installation cannot disable the activation requirement over IPC.
      const guarded = activationRequired && requested?.requireActivation === false
        ? { ...requested, requireActivation: true }
        : requested;
      const web = parseActivationUrl(requested?.enterpriseActivation?.denBaseUrl, isDevMode);
      const existing = previous.enterpriseActivation;
      if (activationRequired && web && parseActivationUrl(requested?.baseUrl, isDevMode)?.origin === web.origin) {
        const activatedAt = now().toISOString();
        const denApiBaseUrl = await resolveSplitApiOrigin(web, fetcher, isDevMode, runtimeConfigTimeoutMs);
        // Do not replace an activation committed by the verified Connect flow while fetching.
        if (desktopActivationRequired(distribution, store.readDesktopBootstrapConfigSync())) {
          const next = await store.setDesktopBootstrapConfig({ ...guarded, apiBaseUrl: denApiBaseUrl }, {
            activatedAt,
            denBaseUrl: web.origin,
            ...(denApiBaseUrl ? { denApiBaseUrl } : {}),
          });
          if (!desktopActivationRequired(distribution, next)) await onActivated(next);
          return next;
        }
      } else if (!activationRequired && web && existing && !existing.denApiBaseUrl
        && parseActivationUrl(existing.denBaseUrl, isDevMode)?.origin === web.origin
        && !attemptedBackfillOrigins.has(web.origin)) {
        attemptedBackfillOrigins.add(web.origin);
        const denApiBaseUrl = await resolveSplitApiOrigin(web, fetcher, isDevMode, runtimeConfigTimeoutMs);
        const current = store.readDesktopBootstrapConfigSync().enterpriseActivation;
        if (denApiBaseUrl && current && !current.denApiBaseUrl
          && current.activatedAt === existing.activatedAt && current.denBaseUrl === existing.denBaseUrl) {
          return store.setDesktopBootstrapConfig(guarded, { ...existing, denApiBaseUrl });
        }
      }
      return store.setDesktopBootstrapConfig(guarded);
    });
    queue = write.then(() => {}, () => {});
    return write;
  };
}
