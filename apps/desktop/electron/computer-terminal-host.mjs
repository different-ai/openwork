import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeRunnerBaseUrl, runnerTokenAudience } from "./automation-runner.mjs";

/** @typedef {typeof import("../../../packages/cli/src/terminal/host.mjs").runTerminalHost} RunTerminalHost */
/** @typedef {import("../../../packages/cli/src/terminal/host.mjs").TerminalHostRequest} HostRequest */
/** @typedef {import("../../../packages/cli/src/terminal/host.mjs").TerminalHostReady} HostReady */
/** @typedef {{ baseUrl: string, token: string, owner: string }} RunnerCredential */
/** @typedef {{ baseUrl?: string, apiBaseUrl?: string, enterpriseActivation?: { denBaseUrl?: string, denApiBaseUrl?: string } }} Bootstrap */

/** @param {string | undefined} resourcesPath @returns {Promise<RunTerminalHost>} */
export async function loadComputerTerminalHost(resourcesPath) {
  const module = resourcesPath
    ? await import(pathToFileURL(join(resourcesPath, "computer-terminal", "host.mjs")).href)
    : await import("../../../packages/cli/src/terminal/host.mjs");
  return module.runTerminalHost;
}

/** @returns {RunnerCredential | null} */
function readRunnerCredential(input) {
  if (typeof input?.baseUrl !== "string" || typeof input?.token !== "string") return null;
  const baseUrl = normalizeRunnerBaseUrl(input.baseUrl);
  if (!baseUrl || runnerTokenAudience(input.token) !== baseUrl) return null;
  try {
    // The unverified claims are only a revocation boundary for token rotation.
    // Den verifies the bearer token before returning any terminal commands.
    const { o, m, r, e } = JSON.parse(Buffer.from(input.token.split(".")[0], "base64url").toString("utf8"));
    if (![o, m, r].every((value) => typeof value === "string" && value.trim()) || r !== input.runnerId
      || !Number.isSafeInteger(e) || e <= Date.now()) return null;
    return { baseUrl, token: input.token, owner: JSON.stringify([baseUrl, o, m, r]) };
  } catch {
    return null;
  }
}

/** @param {string} baseUrl @param {Bootstrap} bootstrap @param {typeof fetch} fetcher @param {AbortSignal} signal */
async function isTrustedRelay(baseUrl, bootstrap, fetcher, signal) {
  const activation = bootstrap.enterpriseActivation;
  const apiBaseUrl = normalizeRunnerBaseUrl(activation?.denApiBaseUrl ?? bootstrap.apiBaseUrl);
  if (activation && apiBaseUrl) return baseUrl === apiBaseUrl;
  if (baseUrl === apiBaseUrl) return true;

  const webBaseUrl = normalizeRunnerBaseUrl(activation?.denBaseUrl ?? bootstrap.baseUrl);
  if (!webBaseUrl) return false;
  if (baseUrl === webBaseUrl || baseUrl === `${webBaseUrl}/api/den`) return true;
  if (activation) return false;
  if (webBaseUrl === "https://app.openworklabs.com"
    && ["https://api.openworklabs.com", "https://api.app.openworklabs.com"].includes(baseUrl)) return true;

  // A self-hosted portal may publish a separate API URL at boot. Read it from
  // the configured portal in main without sending the runner credential.
  const response = await fetcher(new URL("/api/runtime-config", webBaseUrl).href, {
    headers: { Accept: "application/json" },
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]),
  });
  if (response.ok && !response.redirected) {
    const config = await response.json();
    return typeof config?.denApiUrl === "string" && normalizeRunnerBaseUrl(config.denApiUrl) === baseUrl;
  }
  void response.body?.cancel().catch(() => undefined);
  return false;
}

/** @param {typeof fetch} fetcher @param {RunnerCredential} credential @param {HostRequest} body @param {AbortSignal} signal */
async function exchange(fetcher, { baseUrl, token }, body, signal) {
  const response = await fetcher(`${baseUrl}/v1/computer-terminals/host`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    credentials: "omit",
    redirect: "manual",
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => undefined);
    // A redirect is a definitive refusal; never follow it or retry the write.
    throw Object.assign(new Error("The server refused terminal sharing."), {
      status: response.redirected ? 400 : response.status || 400,
    });
  }
  return response.json();
}

/**
 * Holds the existing desktop runner credential and a single opt-in host in memory.
 * @param {{
 *   readBootstrap: () => Bootstrap,
 *   loadHost: () => Promise<RunTerminalHost>,
 *   fetcher: typeof fetch,
 *   spawn: import("../../../packages/cli/src/terminal/host.mjs").TerminalPtySpawn,
 *   cwd: () => string,
 * }} options
 */
export function createComputerTerminalHost({ readBootstrap, loadHost, fetcher, spawn, cwd }) {
  /** @type {RunnerCredential | null} */
  let credential = null;
  /** @type {{ controller: AbortController, credential: RunnerCredential, info: HostReady | null, done: Promise<void> } | null} */
  let sharing = null;

  async function stop() {
    const active = sharing;
    if (!active) return;
    active.info = null;
    active.controller.abort();
    await active.done;
  }

  function status() {
    return sharing?.info ? { ...sharing.info } : null;
  }

  return {
    configure(input) {
      const next = readRunnerCredential(input);
      if (sharing && !sharing.controller.signal.aborted) {
        if (next && sharing.credential.owner === next.owner) sharing.credential = next;
        else void stop();
      }
      credential = next;
    },
    clearCredential() {
      credential = null;
      return stop();
    },
    /** @param {(origin: string, signal: AbortSignal) => Promise<boolean>} confirm @returns {Promise<HostReady>} */
    async start(confirm) {
      const existing = status();
      if (existing) return existing;
      if (sharing) throw new Error("Terminal sharing is already starting or stopping.");
      if (!credential) throw new Error("Connect this computer to OpenWork before sharing its terminal.");

      const controller = new AbortController();
      const { signal } = controller;
      const active = { controller, credential, info: null, done: Promise.resolve() };
      sharing = active;
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("Terminal sharing was cancelled.")), { once: true });
        active.done = (async () => {
          const { baseUrl } = active.credential;
          if (!await isTrustedRelay(baseUrl, readBootstrap(), fetcher, signal).catch(() => false)) {
            reject(new Error("The computer is not connected to a trusted OpenWork server."));
            return;
          }
          signal.throwIfAborted();
          if (!await confirm(new URL(baseUrl).origin, signal)) {
            reject(new Error("Terminal sharing was cancelled."));
            return;
          }
          signal.throwIfAborted();
          const runHost = await loadHost();
          signal.throwIfAborted();
          await runHost({
            request(body, requestSignal) {
              // Revocation can only use the credential for this attempt's old
              // account, even if sign-in has already switched to another one.
              if (body.stop !== true) signal.throwIfAborted();
              return exchange(fetcher, active.credential, body, requestSignal);
            },
            spawn, cwd: cwd(), signal,
            onReady({ code, computerId }) {
              if (signal.aborted) return;
              active.info = { code, computerId };
              resolve({ code, computerId });
            },
          });
        })().catch((error) => {
          const message = error?.status === 404 || error?.status === 403
            ? "Your OpenWork organization or computer does not allow terminal sharing."
            : "Terminal sharing could not start. Check your OpenWork connection and try again.";
          reject(new Error(message));
        }).finally(() => {
          sharing = null;
          reject(new Error("Terminal sharing ended before it was ready."));
        });
      });
    },
    stop,
    status,
  };
}

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   dialog: import("electron").Dialog,
 *   host: ReturnType<typeof createComputerTerminalHost>,
 *   getWindow: () => import("electron").BrowserWindow | null,
 *   document: URL | null,
 *   assertActivation: () => void,
 *   isQuitting: () => boolean,
 * }} options
 */
export function registerComputerTerminalIpc({ ipcMain, dialog, host, getWindow, document, assertActivation, isQuitting }) {
  /** @param {import("electron").IpcMainEvent | import("electron").IpcMainInvokeEvent} event */
  function isTrustedSender(event) {
    const window = getWindow();
    const contents = window && !window.isDestroyed() ? window.webContents : null;
    if (!contents || event.sender !== contents || !event.senderFrame || event.senderFrame !== contents.mainFrame) return false;
    const sender = URL.parse(event.senderFrame.url);
    return Boolean(sender && document && sender.protocol === document.protocol && sender.host === document.host
      && sender.pathname === document.pathname);
  }

  function assertTrustedSender(event) {
    if (!isTrustedSender(event)) throw new Error("Terminal sharing requires the main OpenWork window.");
  }

  ipcMain.handle("openwork:computer-terminal:start", (event) => {
    assertTrustedSender(event);
    assertActivation();
    const window = getWindow();
    return host.start(async (origin, signal) => {
      if (isQuitting() || !isTrustedSender(event) || !window.isFocused()) return false;
      const { response } = await dialog.showMessageBox(window, {
        type: "warning",
        message: "Share this computer’s terminal?",
        detail: `Someone signed in to your OpenWork account who has the access code can run commands and access files as you, outside the sandbox. The connection goes through ${origin}. You can stop sharing in Settings > Devices.`,
        buttons: ["Cancel", "Share Terminal"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal,
      });
      return response === 1 && !isQuitting() && isTrustedSender(event);
    });
  });
  ipcMain.handle("openwork:computer-terminal:stop", (event) => {
    assertTrustedSender(event);
    return host.stop();
  });
  ipcMain.handle("openwork:computer-terminal:status", (event) => {
    assertTrustedSender(event);
    return host.status();
  });
  ipcMain.on("openwork:computer-terminal:session-changed", (event) => {
    if (isTrustedSender(event)) void host.clearCredential();
  });
  return isTrustedSender;
}
