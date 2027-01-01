// Embedded browser panel: tab state, BrowserView lifecycle, native context menus,
// proxy configuration, and browser IPC registrations. Extracted from
// main.mjs as a factory so the main process only owns window creation.
import { constants as fsConstants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";

import { app, BrowserWindow, WebContentsView, clipboard, dialog, nativeImage, session, shell, webContents as electronWebContents } from "electron";
import {
  AGENT_VIEWPORTS,
  DEFAULT_AGENT_VIEWPORT as DEFAULT_PAGE_SIZE,
  BACKGROUND_TAB_VIEWPORT,
  DRAFT_OWNER_KEY,
  agentViewportEmulationCommands,
  backgroundTabEmulationCommands,
  createBrowserTabRegistry,
  fitAgentViewport,
  lockedAgentViewport,
  foregroundTabEmulationCommands,
} from "@openwork/browser-tabs";
import { runDetachedTask as runDetached } from "./process-resilience.mjs";
import { openExternalUrl } from "./open-external.mjs";
import { BrowserTaskError, createBrowserTaskHost } from "@openwork/computer-use/browser-task";
import { agentPermissionDenialMessage, decideAgentPermission, stricterAgentPermissionDecision } from "@openwork/types/den/agent-permissions-runtime";
import { createSecretInterception } from "./browser-secret-interception.mjs";
import { installBrowserPartitionPermissionHandlers } from "./media-permissions.mjs";
import { createWebMcpBroker } from "./webmcp-host.mjs";
import { createWebMcpFramePolicy } from "./webmcp-policy.mjs";
import { createBrowserTabUpdates } from "./browser-tab-updates.mjs";
import { createBrowserPhonePasskeys } from "./browser-phone-passkeys.mjs";
import { openPhonePasskeySheet } from "./phone-passkey-sheet.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BROWSER_SESSION_PARTITION = "persist:openwork-browser";
const BROWSER_DEFAULT_URL = "about:blank";
// URL a user-initiated new tab (the "+" button / opening the browser panel)
// lands on. The agent's programmatic path keeps BROWSER_DEFAULT_URL.
const BROWSER_NEW_TAB_URL = "https://www.google.com";
const MAX_CLOSED_BROWSER_TABS = 20;
const BROWSER_TARGET_RESOLVE_TIMEOUT_MS = 2500;
// Three frames: the page has drawn its latest size and content by then.
const DRAWN_FRAMES = "new Promise(resolve => { let left = 3; const next = () => left-- ? requestAnimationFrame(next) : resolve(true); next(); })";
const DRAWN_PAGE_WAIT_MS = 250;
// Drawn pixels per page pixel; small text stays readable down to here.
const READABLE_SCALE = 0.7;
const BROWSER_SECURITY_PREFERENCES = Object.freeze({
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  // Run the isolated preload in each iframe. Sandboxing still disables Node
  // in website JavaScript, including opener-linked popup contents.
  nodeIntegrationInSubFrames: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
});

export function createBrowserPanel({ getWindow, remoteDebugPort, onDeepLink, readWebsiteRules, websiteRulesWereInForce = false, onWebsiteRulesInForce, showNativeContextMenu, closeNativeContextMenu,
  idleDelayMs = 15_000, memoryDelayMs = 10 * 60_000,
  approveFiles = async () => false, approveCredential = undefined,
  // Secret handles: the app's one store, whether the feature is on (read at each use), and the
  // in-chat question asked before a secret is entered. Without a store nothing here changes.
  secrets = /** @type {ReturnType<typeof import("@openwork/computer-use/browser-secrets").createBrowserSecrets> | undefined} */ (undefined),
  secretsEnabled = /** @type {() => boolean | Promise<boolean>} */ (() => false),
  approveSecret = /** @type {((sessionId: string, request: { site: string, label: string, kind: string, field: string }, signal: AbortSignal) => Promise<boolean>) | undefined} */ (undefined),
  // Fields filled with a private value: whether the feature is on (read at each use), the in-chat question that
  // lists every command and takes what the person pastes, and the runner. What a command prints, and what the
  // person pasted, goes to `secrets` for redaction and to the page.
  valuesEnabled = /** @type {() => boolean | Promise<boolean>} */ (() => false),
  approveValues = /** @type {((sessionId: string, request: { site: string, fills: Array<{ field: string, command: string[] } | { field: string, ask: string, kept?: true }> }, signal: AbortSignal) => Promise<{ approved: boolean, values: Array<string | null>, keep: boolean[], refused?: { code: string, error: string } }>) | undefined} */ (undefined),
  runValueCommand = /** @type {((command: string[], signal: AbortSignal) => Promise<import("@openwork/computer-use/value-command").ValueCommandResult>) | undefined} */ (undefined),
  noteValueFill = /** @type {((sessionId: string, fill: { site: string, field: string, source: "command" | "paste" | "kept", program?: string, result: string }) => void) | undefined} */ (undefined) }) {
  // A page can echo a secret, or keep a placeholder, in its title or address. Whatever of a page
  // this file shows, remembers or logs passes through here first.
  /** @template T @param {T} text @returns {T | string} */
  const pageText = (text) => secrets && typeof text === "string" ? secrets.redactText(text) : text;
  // A failed load names the address it was loading. A task failure is logged as before unless
  // what would be printed holds a secret or a placeholder; then the redacted text is logged instead.
  /** @param {string} label @param {() => unknown} task */
  const runDetachedTask = (label, task) => runDetached(label, task, (message, error) => {
    const printed = inspect(error);
    const safe = pageText(printed);
    console.error(message, safe === printed ? error : safe);
  });
  // The member's agent permission rules for websites, from their desktop
  // config. They apply to every page, frame and request the built-in browser
  // makes, whoever opens it, as the engines apply them to the agent's web fetches.
  // Empty, so every page opens, unless the app reports that the member's
  // organization uses agent permissions; null while those are not yet verified
  // for this sign-in: no page opens meanwhile, and the pages kept closed reload
  // once they arrive. On a computer where website rules were ever in force it
  // starts null, so no page opens before the first verified answer.
  let websiteRules = websiteRulesWereInForce ? null : [];
  // The rules the open pages were last checked against: pages stay open while
  // new rules load, and are checked against them once they arrive.
  let checkedWebsiteRules = [];
  // Each tab kept closed while the rules load, with the address it was opening.
  const tabsWaitingForWebsiteRules = new Map();
  // Sites the member approved under an "Ask first" rule, until the rules change.
  let approvedWebsites = new Set();
  const websiteApprovals = new Map();
  // Most addresses a page requested since it opened, for checking it against new rules.
  const REMEMBERED_REQUESTS = 1_000;
  // How long a frame or other request waits for new rules before it is kept closed.
  const WEBSITE_RULES_WAIT_MS = 20_000;
  // Resolves once new rules arrive; frames and requests made while they load wait for it.
  let websiteRulesArrival = null;
  function websiteRulesArrived() {
    if (!websiteRulesArrival) {
      /** @type {(value?: unknown) => void} */
      let arrive = () => {};
      const arrived = new Promise((resolve) => { arrive = resolve; });
      websiteRulesArrival = { arrived, arrive };
    }
    return websiteRulesArrival.arrived;
  }
  /** Judge local object URLs by their web origin and WebSockets by their HTTP counterpart. */
  function websiteAddress(url) {
    if (String(url).startsWith("blob:")) return URL.parse(url)?.origin ?? url;
    return String(url).replace(/^ws(s?):/i, "http$1:");
  }
  /** What the rules decide for an address; while new rules load, nothing opens. */
  function websiteDecision(url) {
    if (websiteRules === null) {
      return { effect: "deny", waiting: true, message: "Your organization's agent permissions are still loading. This page opens once they have." };
    }
    const decision = decideAgentPermission(websiteRules, "webfetch", [websiteAddress(url)]);
    return decision.rule && decision.effect !== "allow"
      ? { effect: decision.effect, rule: decision.rule, message: agentPermissionDenialMessage(decision.rule, decision.resource) }
      : { effect: "allow" };
  }
  /** Whether the member approved the site of an address under an "Ask first" rule. */
  function websiteApproved(url) {
    try { return approvedWebsites.has(new URL(websiteAddress(url)).origin); } catch { return false; }
  }
  /** Asks the member before a page opens under an "Ask first" rule; anything but an approval keeps it closed. */
  function approveWebsite(url, rule) {
    let site;
    try { site = new URL(url); } catch { return Promise.resolve(false); }
    if (approvedWebsites.has(site.origin)) return Promise.resolve(true);
    const pending = websiteApprovals.get(site.origin);
    if (pending) return pending;
    const rules = websiteRules;
    const parent = viewHost();
    const approval = (parent && !parent.isDestroyed()
      ? dialog.showMessageBox(parent, {
        type: "question",
        buttons: ["Open", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: `Open ${site.host}?`,
        detail: `Your organization's agent permissions ask before this site opens (set for ${rule.source}).`,
      }).then(({ response }) => response === 0)
      : Promise.resolve(false))
      .catch(() => false)
      // Rules that changed while the member decided get a fresh question.
      .then((approved) => approved && rules === websiteRules)
      .then((approved) => {
        if (approved) approvedWebsites.add(site.origin);
        return approved;
      })
      .finally(() => websiteApprovals.delete(site.origin));
    websiteApprovals.set(site.origin, approval);
    return approval;
  }
  /**
   * Throws when the website rules keep a page, frame or other request closed.
   * A page under an "Ask first" rule opens once the member approves; frames
   * and other requests never ask, and pass only for a site already approved.
   * While new rules load, a page is kept closed and reopened once they arrive,
   * and a frame or other request waits for them.
   */
  async function checkWebsiteRules(url, { page = false } = {}) {
    if (websiteRules === null && !page) {
      let timer;
      await Promise.race([websiteRulesArrived(), new Promise((resolve) => { timer = setTimeout(resolve, WEBSITE_RULES_WAIT_MS); })]);
      clearTimeout(timer);
    }
    const decision = websiteDecision(url);
    if (decision.effect === "allow") return;
    if (decision.effect === "ask" && (page ? await approveWebsite(url, decision.rule) : websiteApproved(url))) return;
    throw Object.assign(new Error(decision.message), { code: "organization_policy_denied", websiteRule: true, waiting: decision.waiting === true, blocked: decision.effect === "deny" && decision.waiting !== true });
  }
  /**
   * The page a tab shows instead of a site a website rule blocks, like a
   * browser's own "blocked by your administrator" page: the same words for
   * every rule, without naming the rule or who it is set for.
   * @param {string} url
   * @returns {{ code: "blocked_by_organization"; message: string; url: string; errorCode: number; errorDescription: string }}
   */
  function blockedSitePage(url) {
    return {
      code: "blocked_by_organization",
      message: "Your organization doesn't allow you to view this site.",
      url,
      errorCode: -22,
      errorDescription: "ERR_BLOCKED_BY_ADMINISTRATOR",
    };
  }
  /** Whether a tab shows an error page in place of its document. */
  function showsErrorPage(tab) {
    return tab.loadError?.code === "page_load_failed" || tab.loadError?.code === "blocked_by_organization";
  }
  /**
   * A site under an "Ask first" rule passes here; the member is asked
   * as its page loads. Opening a link
   * outside OpenWork is not a built-in browser load.
   */
  async function checkBrowserPolicy(input) {
    const decision = input.external ? { effect: "allow" } : websiteDecision(input.url);
    if (decision.effect === "deny") throw Object.assign(new Error(decision.message), { code: "organization_policy_denied" });
  }
  /** What rules decide for an address, with a site the member approved under "Ask first" allowed. */
  function approvedEffect(rules, approvals, address) {
    const effect = decideAgentPermission(rules, "webfetch", [address]).effect;
    if (effect !== "ask") return effect;
    try { return approvals.has(new URL(address).origin) ? "allow" : effect; } catch { return effect; }
  }
  /** Whether the current rules and approvals block or ask first for an address the earlier ones let open. */
  function newlyRestricted(previousRules, previousApprovals, url) {
    const address = websiteAddress(url);
    if (!/^https?:/i.test(address)) return false;
    const before = approvedEffect(previousRules, previousApprovals, address);
    const after = approvedEffect(websiteRules, approvedWebsites, address);
    return after !== before && stricterAgentPermissionDecision(before, after) === after;
  }
  /** Remembers what a page requested, so new website rules can tell whether they restrict it. */
  function rememberRequest(tab, url) {
    if (tab.requests.size >= REMEMBERED_REQUESTS) {
      tab.requestsOverflowed = true;
      return;
    }
    try {
      const { origin, pathname } = new URL(url);
      tab.requests.add(`${origin}${pathname}`);
    } catch { /* not an address */ }
  }
  /**
   * Replaces a page on a site the new rules restrict with a blank page at
   * once, so it is not usable even while the member is asked. A blocked site
   * shows the blocked page; a site that asks first loads again through the
   * request check, which asks.
   */
  function closeRestrictedPage(tab, url) {
    const contents = tab.view.webContents;
    const blocked = websiteDecision(url).effect === "deny";
    tab.closingRestrictedPage = true;
    tab.loadError = blocked ? blockedSitePage(url) : null;
    if (blocked) tab.view.setVisible(false);
    runDetachedTask("close a page agent permissions restrict", async () => {
      await contents.loadURL("about:blank");
      if (!blocked && getBrowserTab(tab.tabId) === tab && !contents.isDestroyed()) await contents.loadURL(url);
    });
  }
  function setWebsiteRules(rules) {
    if (JSON.stringify(rules) === JSON.stringify(websiteRules)) return;
    websiteRules = rules;
    if (rules === null) return;
    if (rules.length > 0) onWebsiteRulesInForce?.();
    websiteRulesArrival?.arrive();
    websiteRulesArrival = null;
    const previousRules = checkedWebsiteRules;
    const previousApprovals = approvedWebsites;
    checkedWebsiteRules = rules;
    // Sites approved under "Ask first" stay approved until the rules change;
    // pages open on them are then asked about again.
    if (JSON.stringify(rules) !== JSON.stringify(previousRules)) approvedWebsites = new Set();
    const waiting = [...tabsWaitingForWebsiteRules];
    tabsWaitingForWebsiteRules.clear();
    for (const [tab, url] of waiting) {
      if (getBrowserTab(tab.tabId) !== tab || tab.view.webContents.isDestroyed()) continue;
      tab.loadError = null;
      runDetachedTask("open a page held for agent permissions", () => tab.view.webContents.loadURL(url));
    }
    // A page already open on a site the new rules block or ask first for is
    // closed at once. A page that has a frame of such a site, or requested
    // anything from one, loads again, so the request check keeps those out.
    for (const tab of browserTabs.values()) {
      const contents = tab.view.webContents;
      if (contents.isDestroyed() || waiting.some(([waitingTab]) => waitingTab === tab) || showsErrorPage(tab)) continue;
      const url = contents.getURL();
      // A blank popup can contain a live document belonging to its opener.
      const policyUrl = url === "about:blank" ? contents.mainFrame.origin : url;
      if (newlyRestricted(previousRules, previousApprovals, policyUrl)) {
        closeRestrictedPage(tab, policyUrl);
        continue;
      }
      let frames;
      try { frames = contents.mainFrame.framesInSubtree.map((frame) => frame.url); } catch { frames = []; }
      if (!tab.requestsOverflowed && ![...frames, ...tab.requests].some((address) => newlyRestricted(previousRules, previousApprovals, address))) continue;
      tab.websiteRecheck = true;
      runDetachedTask("check an open page against new agent permissions", () => contents.loadURL(url));
    }
    sendBrowserState();
  }
  let browserSessionHooksInstalled = false;
  function installBrowserSessionHooks() {
    if (browserSessionHooksInstalled) return;
    // The manager is constructed before app.whenReady(). Only acquire the
    // Electron session when creating a tab, after native window setup.
    const browserSession = session.fromPartition(BROWSER_SESSION_PARTITION);
    browserSession.on("will-download", (_event, item, contents) => {
      const tab = [...browserTabs.values()].find((candidate) => candidate.view.webContents === contents);
      if (!tab) return;
      tab.downloads.add(item);
      updateTabActivity(tab);
      item.once("done", () => {
        tab.downloads.delete(item);
        updateTabActivity(tab);
      });
    });
    browserSessionHooksInstalled = true;
    // The session request boundary covers normal navigation, redirects, frames,
    // scripted fetches and CDP navigation; window navigation events do not.
    browserSession.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
      if (["about:", "data:", "blob:"].some((scheme) => details.url.startsWith(scheme))) { callback({ cancel: false }); return; }
      const tab = [...browserTabs.values()].find((item) => item.view.webContents.id === details.webContentsId);
      if (tab?.lookupUrl && (details.resourceType === "webSocket" || !["GET", "HEAD"].includes(details.method))) tab.lookupUrl = null;
      const owner = registry.ownerOf(tab?.tabId);
      const documentGeneration = tab?.documentGeneration;
      const guard = details.resourceType === "mainFrame" ? taskHost.navigationGuard(tab?.tabId) : null;
      if (tab && details.resourceType !== "mainFrame") rememberRequest(tab, details.url);
      // Browser tasks wait for requests an action started before reporting settled.
      if (tab && details.resourceType !== "webSocket") tab.inFlight.set(details.id, Date.now());
      Promise.resolve().then(async () => {
        // Every request follows the website rules; only a page may ask first.
        const page = details.resourceType === "mainFrame";
        await checkWebsiteRules(details.url, { page });
        const checkedRules = websiteRules;
        const validate = await guard?.(details.url);
        // Rules that changed during navigation approval apply to this request too.
        if (websiteRules !== checkedRules) await checkWebsiteRules(details.url, { page });
        return validate;
      })
        .then((validate) => {
          try {
            validate?.();
            if (tab && details.resourceType === "mainFrame" && (getBrowserTab(tab.tabId) !== tab || tab.view.webContents.isDestroyed() || registry.ownerOf(tab.tabId) !== owner)) throw new Error("Browser navigation owner changed");
          } catch { callback({ cancel: true }); return; }
          callback({ cancel: false });
        }, (error) => {
          if (error?.websiteRule && tab && details.resourceType === "mainFrame"
            && getBrowserTab(tab.tabId) === tab && !tab.view.webContents.isDestroyed()) {
            tab.loadError = error.blocked ? blockedSitePage(details.url) : { code: "organization_policy_denied", message: error.message };
            if (error.blocked) tab.view.setVisible(false);
            if (error.waiting) tabsWaitingForWebsiteRules.set(tab, details.url);
            // A navigation that cut short the blank page replacing a restricted
            // one must not leave that page in place.
            if (tab.closingRestrictedPage) runDetachedTask("close a page agent permissions restrict", () => tab.view.webContents.loadURL("about:blank"));
            sendBrowserState();
            callback({ cancel: true });
            return;
          }
          if (tab && getBrowserTab(tab.tabId) === tab && !tab.view.webContents.isDestroyed()
            && registry.ownerOf(tab.tabId) === owner && tab.documentGeneration === documentGeneration
            && !showsErrorPage(tab)
            && (error?.code === "policy_unavailable" || error?.code === "organization_policy_denied")) {
            tab.loadError = {
              code: error.code,
              message: error.code === "organization_policy_denied"
                ? "This page may be incomplete. Your organization's policy blocked a browser request."
                : "This page may be incomplete. Your organization's policy could not be verified.",
            };
            sendBrowserState();
          }
          callback({ cancel: true });
        });
    });
    const finished = (details) => { [...browserTabs.values()].find((item) => item.view.webContents.id === details.webContentsId)?.inFlight.delete(details.id); };
    browserSession.webRequest.onCompleted({ urls: ["<all_urls>"] }, finished);
    browserSession.webRequest.onErrorOccurred({ urls: ["<all_urls>"] }, finished);
  }
  // tabId -> { tabId, view, favicon, background }. Order, ownership, the active
  // tab per conversation, and which conversation is on screen live in the
  // registry; this map only holds the native views.
  let browserSession = null;
  let webMcpFramePolicy = null;
  function ensureBrowserSession() {
    if (!browserSession) {
      browserSession = session.fromPartition(BROWSER_SESSION_PARTITION);
      installBrowserPartitionPermissionHandlers(browserSession);
      // Capture the first response, before a view can load any document.
      webMcpFramePolicy = createWebMcpFramePolicy(browserSession);
      webMcpFramePolicy.install();
    }
    return browserSession;
  }
  function ensureWebMcpFramePolicy() {
    ensureBrowserSession();
    return webMcpFramePolicy;
  }
  const browserTabs = new Map();
  const tabUpdates = createBrowserTabUpdates(() => {
    sendToRenderer("openwork:browser:state", browserStatePayload());
    phonePasskeys.refresh();
  });
  const suspendedTabs = new Map();
  const restoringLookups = new Map();
  const registry = createBrowserTabRegistry();
  // URL-only, memory-only history. Closed pages never retain task/approval/CDP
  // handles, and a conversation can only reopen its own most recent entry.
  let closedTabs = [];
  let shortcutFocus = null;
  let reopeningTab = false;
  let browserViewVisible = false;
  // How the renderer presents the visible conversation's browser
  // ({ sessionId, mode }), so Escape inside a full-screen page can leave full
  // screen. It never survives a conversation switch.
  let browserPresentation = null;
  let backgroundWindow = null;
  // The browser's own OS window while the person has it popped out, and whether
  // the on-screen page is in it rather than in the app window. Each bounds call
  // says which window it measured, so the page moves once its new place exists.
  let popOutWindow = null;
  let pageInPopOut = false;
  // Last accepted geometry in window DIPs. Reattaching must not scale an old
  // CSS rectangle with a newer zoom while the renderer is still catching up.
  let lastBrowserBounds = null;
  let lastBrowserZoomFactor = null;
  let browserTabCounter = 0;
  // Active proxy for the built-in browser session: { rules, username, password }.
  let browserProxy = null;
  let browserControlEnabled = true;
  let menuRequest = null;
  let menuShowSerial = 0;
  let linkChoiceRequest = null;
  let linkChoiceCounter = 0;
  const webMcpRefreshTimers = new Map();

  function window() {
    return getWindow?.() ?? null;
  }

  /** The window the on-screen page is in: the popped-out browser, or the app. */
  function viewHost() {
    return pageInPopOut && popOutWindow && !popOutWindow.isDestroyed() ? popOutWindow : window();
  }

  /** Send an IPC message to the main renderer, guarding against disposed frames. */
  function sendToRenderer(channel, payload) {
    const mainWindow = window();
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    try { mainWindow.webContents.send(channel, payload); } catch { /* window closing */ }
  }

  function createBrowserTabId() {
    browserTabCounter += 1;
    return `tab_${Date.now().toString(36)}_${browserTabCounter.toString(36)}`;
  }

  function normalizeBrowserUrl(url, fallback = BROWSER_DEFAULT_URL) {
    const target = typeof url === "string" && url.trim() ? url.trim() : fallback;
    if (!target || target === "about:blank") return "about:blank";
    return /^https?:\/\//i.test(target) ? target : `https://${target}`;
  }

  async function browserTaskAllowed(url) {
    if (!browserControlEnabled || typeof readWebsiteRules !== "function") return false;
    try {
      await checkBrowserPolicy({ url });
      return browserControlEnabled;
    } catch {
      return false;
    }
  }

  function isMainWindowAllowedNavigation(url) {
    if (!url) return true;
    if (url.startsWith("file://") || url.startsWith("data:")) return true;
    try {
      const target = new URL(url);
      if (target.hostname === "127.0.0.1" || target.hostname === "localhost" || target.hostname === "[::1]") return true;
      const currentUrl = window()?.webContents.getURL();
      if (!currentUrl || currentUrl === "about:blank") return true;
      const current = new URL(currentUrl);
      return target.origin === current.origin;
    } catch {
      return true;
    }
  }

  function routeBlockedMainWindowNavigation(url) {
    if (!/^https?:\/\//i.test(String(url ?? ""))) return;
    const ownerSessionId = registry.visibleSessionId();
    // Promise callbacks still run inside Electron's native navigation event.
    // Defer the whole routing operation, not just the main-window stop.
    setImmediate(() => {
      runDetachedTask("open linked browser page", () => openBrowserUrlForAutomation(url, "builtin", { ownerSessionId }));
    });
  }

  // Absent unless this launch opened the debug port. Browser tools never need it.
  function cdpBrowserUrl() {
    return remoteDebugPort > 0 ? `http://127.0.0.1:${remoteDebugPort}` : undefined;
  }

  /**
   * Open a URL for an agent. The tab belongs to the conversation that asked
   * (`ownerSessionId`). When that conversation is on screen the tab surfaces as
   * before; a new origin waits for review without contacting the destination
   * or switching the visible conversation.
   */
  async function openBrowserUrlForAutomation(rawUrl, provider = "auto", { ownerSessionId = null } = {}) {
    const requestedProvider = String(provider || "auto").trim().toLowerCase();
    const url = normalizeBrowserUrl(rawUrl);
    const result = await taskHost.request({ sessionId: ownerSessionId, operation: "open", args: { url, provider: requestedProvider, disposition: "keep" } });
    if (!result.ok) throw new BrowserTaskError(result.code, result.error);
    // Electron supplies the exact target without a marker navigation or focus.
    const tab = getBrowserTab(result.tabId);
    const targetId = tab.view.webContents.getOrCreateDevToolsTargetId();
    tab.lookupUrl = null;
    tab.externalCdpControl = true;
    wakeTab(tab);
    return {
      provider: "builtin",
      browser_url: cdpBrowserUrl(),
      target_id: targetId,
      tab_id: result.tabId,
      url: pageText(tab.view.webContents.getURL()),
      owner_session_id: registry.ownerOf(result.tabId),
      visible: registry.surfacingFor(result.tabId) === "foreground",
    };
  }

  async function openBrowserTab(url, ownerSessionId, signal = undefined, beforeLoad = undefined) {
    signal?.throwIfAborted();
    const tab = createBrowserTab("about:blank", { select: true, initializeBlank: false, deferBackground: true, ownerSessionId, automationProtected: true });
    tab.operation = true;
    let cleanupQueued = false;
    const closeAfterNavigation = (error = undefined) => {
      if (cleanupQueued) return;
      cleanupQueued = true;
      // Revoke the tab/control synchronously, before a retry can reuse them.
      // Only native destruction waits for the navigation callback to unwind.
      if (getBrowserTab(tab.tabId) === tab) closeBrowserTab(tab.tabId, false, error, { deferNativeClose: true });
    };
    const stop = () => closeAfterNavigation(signal?.reason);
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await beforeLoad?.(tab);
      if (tab.agentTab === "working") {
        const target = new URL(url);
        if (!target.search && !target.hash && !target.username && !target.password
          && !/(?:auth|login|sign[-_]?in|checkout|payment|token|password|verify|reset)/i.test(target.pathname)) tab.lookupUrl = url;
      }
      signal?.throwIfAborted();
      if (getBrowserTab(tab.tabId) !== tab || tab.view.webContents.isDestroyed() || registry.ownerOf(tab.tabId) !== ownerSessionId) throw new BrowserTaskError("tab_closed", "The browser tab closed or changed owner before navigation.");
      await tab.view.webContents.loadURL(url); signal?.throwIfAborted();
      tab.deferBackground = false;
      await lockAgentViewport(tab);
      signal?.throwIfAborted();
      // Sites pick their phone pages from the first request's user agent.
      if (tab.agentViewportSize?.mobile) { await tab.view.webContents.loadURL(tab.view.webContents.getURL()); signal?.throwIfAborted(); }
      return tab;
    }
    catch (error) {
      // Preserve the initiating failure when last-tab cleanup revokes control.
      closeAfterNavigation(error);
      throw error;
    }
    finally { signal?.removeEventListener("abort", stop); tab.operation = false; sendBrowserState(); }
  }

  function getBrowserTab(tabId = registry.onScreenTabId()) {
    return tabId ? browserTabs.get(tabId) ?? null : null;
  }

  function tabForView(view) {
    for (const tab of browserTabs.values()) {
      if (tab.view === view) return tab;
    }
    return null;
  }

  function getActiveBrowserView() {
    return getBrowserTab()?.view ?? null;
  }

  function getActiveWebContents() {
    if (getBrowserTab()?.suspending) throw new Error("Browser tab is suspending.");
    return getActiveBrowserView()?.webContents ?? null;
  }

  function getBrowserTabLabel(title, url) {
    if (title) {
      return title;
    }

    if (url && url !== "about:blank") {
      return url;
    }

    return "New tab";
  }

  function browserTabToPanelTab(tabId, tab, fresh = true) {
    const page = tabUpdates.read(tab.view.webContents, fresh);
    const failed = showsErrorPage(tab) ? tab.loadError : null;
    const url = pageText(failed?.url ?? page.url);
    const title = failed ? "" : pageText(page.title);
    const isLoading = page.isLoading;

    return {
      id: tabId,
      type: "browser",
      label: getBrowserTabLabel(title, url),
      url,
      favicon: pageText(tab.favicon ?? null),
      status: tab.suspending ? "suspending" : tab.operation ? "restoring" : isLoading ? "loading" : "ready",
      automationProtected: tab.automationProtected,
      canGoBack: page.canGoBack,
      canGoForward: page.canGoForward,
      ownerSessionId: registry.ownerOf(tabId),
      loadError: tab.loadError && "url" in tab.loadError ? { ...tab.loadError, url: pageText(tab.loadError.url) } : tab.loadError,
      browserTask: tab.browserTask,
      agentViewport: tab.agentViewport
        ? { key: tab.agentViewport, width: tab.agentViewportSize.width, height: tab.agentViewportSize.height, scale: tab.viewportScale }
        : null,
      siteToolCount: Number.isInteger(tab.webMcpToolCount) ? tab.webMcpToolCount : 0,
      siteTools: Array.isArray(tab.webMcpTools) ? tab.webMcpTools : [],
      siteToolActivity: Array.isArray(tab.webMcpActivity) ? tab.webMcpActivity : [],
    };
  }

  function listBrowserTabs(fresh = true) {
    return registry
      .list()
      .map(({ tabId }) => {
        const tab = browserTabs.get(tabId);
        if (!tab || tab.view.webContents.isDestroyed()) return suspendedTabs.get(tabId) ?? null;
        return browserTabToPanelTab(tabId, tab, fresh);
      })
      .filter(Boolean);
  }

  function browserStatePayload(fresh = false) {
    return {
      activeTabId: registry.onScreenTabId(),
      activeTabIdByOwner: registry.activeTabIdByOwner(),
      visibleSessionId: registry.visibleSessionId(),
      tabs: listBrowserTabs(fresh),
    };
  }

  // Read the actual native hierarchy, not the registry's intended surfacing.
  // A tab can be logically background while its native view covers the app.
  function browserNativeViews() {
    const mainWindow = window();
    const children = mainWindow?.contentView.children ?? [];
    return [...browserTabs.values()].map(({ tabId, view }) => {
      const index = children.indexOf(view);
      return {
        tabId,
        attached: index !== -1,
        // BrowserWindow's primary renderer is below the entire contentView.
        aboveApp: index !== -1,
        poppedOut: Boolean(popOutWindow && !popOutWindow.isDestroyed() && popOutWindow.contentView.children.includes(view)),
        focused: !view.webContents.isDestroyed() && view.webContents.isFocused(),
        visible: view.getVisible(),
        bounds: view.getBounds(),
      };
    });
  }

  function browserTabUrl(tab) {
    const url = tab?.view?.webContents?.getURL?.();
    return typeof url === "string" && url && url !== "about:blank" ? url : null;
  }

  function isHttpUrl(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }

  function normalizeMenuPoint(point) {
    if (!point || typeof point !== "object") {
      return { x: 0, y: 0 };
    }
    const x = Number(point.x);
    const y = Number(point.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { x: 0, y: 0 };
    }
    return { x, y };
  }

  function hideContextMenu() {
    if (!menuRequest) return;
    menuShowSerial += 1;
    menuRequest = null;
    closeNativeContextMenu();
  }

  function tabMenuRequest(tab, point) {
    const url = browserTabUrl(tab);
    const handback = taskHost.handoffFor(tab.tabId);
    return {
      source: "tab",
      handback,
      tabId: tab.tabId,
      ownerSessionId: registry.ownerOf(tab.tabId),
      url,
      point: normalizeMenuPoint(point),
      items: [
        ...(browserControlEnabled && browserTabVisible(tab.tabId) && registry.ownerOf(tab.tabId) ? [
          handback ? { type: "item", id: "hand-back", label: "Return control to agent" }
            : { type: "item", id: "private-entry", label: "Take private control" },
          { type: "separator" },
        ] : []),
        { type: "item", id: "copy-url", label: "Copy URL", enabled: !!url },
        { type: "item", id: "open-external", label: "Open in Browser", enabled: !!url && isHttpUrl(url) },
        { type: "separator" },
        { type: "item", id: "close-tab", label: "Close Tab" },
        { type: "item", id: "close-all-tabs", label: "Close All Tabs" },
      ],
    };
  }

  async function showBrowserTabContextMenu(tabId, point) {
    const tab = getBrowserTab(String(tabId ?? ""));
    if (!window() || !tab || tab.view.webContents.isDestroyed()) return;

    await showContextMenu(tabMenuRequest(tab, point));
  }

  async function showLinkContextMenu({ url, point, sessionId }) {
    if (typeof url !== "string" || !isHttpUrl(url) || url.length > 32_768) return;
    const parsed = new URL(url);
    if (parsed.username || parsed.password || /[\u0000-\u001f\u007f]/.test(url)) return;
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    // A later focus change must not retarget the captured link.
    const ownerSessionId = normalizeSessionId(sessionId) ?? registry.visibleSessionId();
    await showContextMenu({
      source: "link",
      url,
      ownerSessionId,
      point: normalizeMenuPoint(point),
    });
  }

  async function writeClipboardText(text, label) {
    try {
      await clipboard.writeText(text);
    } catch (error) {
      console.warn(`[browser] Could not copy ${label}`, error);
    }
  }

  async function showPageContextMenu(tab, params) {
    if (!browserTabVisible(tab.tabId)) return;
    const contents = tab.view.webContents;
    const items = [];
    const actions = new Map();
    const add = (id, label, action, enabled = true) => {
      items.push({ type: "item", id, label, enabled });
      actions.set(id, action);
    };
    const separator = () => { if (items.length) items.push({ type: "separator" }); };
    if (params.linkURL) {
      add("open-new-tab", "Open Link in New Tab", null, isHttpUrl(params.linkURL));
      add("copy-link", "Copy Link Address", () => writeClipboardText(params.linkURL, "link address"));
    }
    if (params.mediaType === "image") {
      separator();
      add("copy-image", "Copy Image", () => contents.copyImageAt(params.x, params.y), params.hasImageContents === true);
      if (params.srcURL) add("copy-image-address", "Copy Image Address", () => writeClipboardText(params.srcURL, "image address"));
    }
    if (params.isEditable || params.selectionText) {
      separator();
      const edit = (id, label, flag) => add(id, label, () => contents[id](), params.editFlags?.[flag] === true);
      if (params.isEditable) {
        edit("undo", "Undo", "canUndo");
        edit("redo", "Redo", "canRedo");
        separator();
        edit("cut", "Cut", "canCut");
      }
      edit("copy", "Copy", "canCopy");
      if (params.isEditable) {
        edit("paste", "Paste", "canPaste");
        edit("selectAll", "Select All", "canSelectAll");
      }
    }
    if (!params.isEditable && !params.selectionText && !params.linkURL && params.mediaType !== "image") {
      add("back", "Back", () => contents.goBack(), contents.canGoBack());
      add("forward", "Forward", () => contents.goForward(), contents.canGoForward());
      add("reload", "Reload", () => contents.reload());
    }
    // Chromium supplies view-relative coordinates, already in window DIPs.
    // Convert to app CSS pixels for the shared helper, not through page zoom.
    const bounds = tab.view.getBounds();
    const appZoom = viewHost().webContents.getZoomFactor();
    await showContextMenu({
      source: "page", tabId: tab.tabId, ownerSessionId: registry.ownerOf(tab.tabId),
      url: params.linkURL, items, actions,
      point: { x: (bounds.x + params.x) / appZoom, y: (bounds.y + params.y) / appZoom },
    });
  }

  async function showContextMenu(request) {
    hideContextMenu();
    const showSerial = ++menuShowSerial;
    // A page's menu opens over the page, wherever the page is.
    const menuWindow = () => (request.source === "page" ? viewHost() : window());
    const host = menuWindow();
    if (!host || host.isDestroyed() || host.webContents.isDestroyed()) return;
    const tab = request.tabId ? getBrowserTab(request.tabId) : null;
    const isCurrent = () => showSerial === menuShowSerial && menuWindow() === host
      && !host.isDestroyed() && !host.webContents.isDestroyed()
      && (!tab || (getBrowserTab(tab.tabId) === tab && !tab.view.webContents.isDestroyed() && registry.ownerOf(tab.tabId) === request.ownerSessionId))
      && (request.source !== "page" || browserTabVisible(request.tabId));
    const dismiss = () => { if (menuRequest === request) hideContextMenu(); };
    const invalidate = () => {
      if (showSerial !== menuShowSerial) return;
      dismiss();
      menuShowSerial += 1;
    };
    const navigated = (_event, _url, _isInPlace, isMainFrame) => { if (isMainFrame || request.source === "page") invalidate(); };
    menuRequest = request;
    host.on("blur", dismiss);
    host.webContents.on("did-start-navigation", navigated);
    host.webContents.on("destroyed", invalidate);
    tab?.view.webContents.on("did-start-navigation", navigated);
    try {
      if (request.source === "link") {
        request.items = [
          { type: "item", id: "open-builtin", label: "Open in OpenWork" },
          { type: "item", id: "open-external", label: "Open in external browser" },
          { type: "separator" },
          { type: "item", id: "copy-url", label: "Copy Link Address" },
        ];
      }
      // The native helper owns zoom conversion and resolves only an ID or null.
      const itemId = await showNativeContextMenu({ items: request.items, point: request.point }, host);
      if (!isCurrent()) return;
      menuRequest = null;
      if (!request.items.some((item) => item.type === "item" && item.id === itemId && item.enabled !== false)) return;
      // Once selected, changing conversations must not retarget or cancel the
      // captured link. A newer menu or destroyed document still invalidates it.
      await handleMenuChoice(request, itemId, isCurrent);
    } finally {
      dismiss();
      host.removeListener("blur", dismiss);
      host.webContents.removeListener("did-start-navigation", navigated);
      host.webContents.removeListener("destroyed", invalidate);
      tab?.view.webContents.removeListener("did-start-navigation", navigated);
    }
  }

  async function handleMenuChoice(request, itemId, isCurrent) {
    const tab = getBrowserTab(request.tabId);

    if ((request.source === "link" && itemId !== "copy-url") || (request.source === "page" && itemId === "open-new-tab")) {
      try {
        const external = request.source === "link" && itemId !== "open-builtin";
        await checkBrowserPolicy({ url: request.url, external });
        if (!isCurrent()) return;
        if (!external) {
          createBrowserTab(request.url, { ownerSessionId: request.ownerSessionId, initializeBlank: false, forPerson: true });
        } else {
          const result = await openExternalUrl(request.url);
          // A slow browser is still opening the link; only a real failure needs a dialog.
          if (!result.ok && !result.pending) throw new Error(result.error);
        }
      } catch (error) {
        if (isCurrent()) {
          await dialog.showMessageBox(window(), {
            type: "error", message: "Could not open this link",
            detail: error instanceof Error ? error.message : "Your browser may be unavailable, or your organization may restrict this destination. You can copy the link address instead.",
          });
        }
      }
      return;
    }

    if (request.source === "page") {
      await request.actions.get(itemId)?.();
      return;
    }

    switch (itemId) {
      case "private-entry":
        if (tab && browserTabVisible(tab.tabId)) taskHost.handoff(tab.tabId);
        return;
      case "hand-back":
        if (tab && request.handback) taskHost.resume(tab.tabId, request.handback);
        return;
      case "copy-url":
        if (request.url) await writeClipboardText(request.url, "link address");
        break;
      case "open-external":
        if (request.url && isHttpUrl(request.url)) {
          if (isCurrent()) await shell.openExternal(request.url);
        }
        break;
      case "close-tab":
        if (tab) closeUserBrowserTab(tab.tabId);
        break;
      case "close-all-tabs":
        closeAllBrowserTabs(true);
        break;
    }
  }

  function resolveBrowserProxyInput(input) {
    const raw = String(input ?? "").trim();
    const envMatch = raw.match(/^env:([A-Za-z0-9_]+)$/i);
    if (!envMatch) return raw;
    const key = `OPENWORK_BROWSER_PROXY_${envMatch[1].toUpperCase()}`;
    const value = String(process.env[key] ?? "").trim();
    if (!value) throw new Error(`No proxy configured: set the ${key} environment variable to a proxy URL.`);
    return value;
  }

  function parseBrowserProxyInput(input) {
    const raw = resolveBrowserProxyInput(input);
    if (!raw) return null;
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
    let url;
    try {
      url = new URL(withScheme);
    } catch {
      throw new Error(`Invalid proxy URL: ${raw}`);
    }
    if (!url.hostname || !url.port) {
      throw new Error("Proxy must include host and port, e.g. http://user:pass@host:8080 or socks5://host:1080.");
    }
    const scheme = url.protocol.replace(/:$/, "").toLowerCase();
    return {
      rules: `${scheme}://${url.hostname}:${url.port}`,
      username: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
  }

  function browserProxyState() {
    return {
      proxy: browserProxy
        ? { rules: browserProxy.rules, authenticated: Boolean(browserProxy.username) }
        : null,
    };
  }

  function browserTabVisible(tabId) {
    const tab = getBrowserTab(tabId);
    return !!tab && browserViewVisible && registry.onScreenTabId() === tabId
      && viewHost()?.contentView.children.includes(tab.view) === true && tab.view.getVisible();
  }
  // Passkeys from a phone (browserPhonePasskeys, off by default). Only the
  // person sees the QR code, in a sheet over the tab that asked, and only while
  // that tab is on screen. Nothing is sent to the app or to agents.
  const phonePasskeys = createBrowserPhonePasskeys({
    getSession: () => ensureBrowserSession(),
    tabForFrame: (frame) => {
      let contents = null;
      try { contents = electronWebContents.fromFrame(/** @type {import("electron").WebFrameMain} */ (frame)); } catch { return null; }
      if (!contents) return null;
      return [...browserTabs.values()].find((tab) => !tab.suspending && tab.view.webContents === contents) ?? null;
    },
    ownerOf: (tabId) => (registry.has(tabId) ? registry.ownerOf(tabId) : undefined),
    isTabOnScreen: (tabId) => {
      const parent = viewHost();
      return !!parent && !parent.isDestroyed() && parent.isVisible() && !parent.isMinimized() && browserTabVisible(tabId);
    },
    // Only on a Mac so far: Windows shows its own passkey window, and Linux can
    // offer a code without Bluetooth. A debugging port would let any program on
    // this computer read the code, so there is no code while one is open.
    isAvailable: () => process.platform === "darwin" && !(remoteDebugPort > 0)
      && !app.commandLine.hasSwitch("remote-debugging-port") && !app.commandLine.hasSwitch("remote-debugging-pipe"),
    // Only the person can finish this, so an agent working here stops and waits.
    onRequested: (tabId) => {
      if (getBrowserTab(tabId)?.agentTurn || taskHost.stateFor(tabId).controller) {
        taskHost.handoff(tabId);
      }
    },
    onShown: () => sendToRenderer("openwork:browser:state", { ...browserStatePayload(), phonePasskeyShown: true }),
    // The page can move between the main window and its own; the code follows it.
    sheetHost: () => viewHost(),
    openSheet: (view, actions) => {
      const parent = viewHost();
      if (!parent || parent.isDestroyed()) return { update() {}, close() {} };
      return openPhonePasskeySheet(BrowserWindow, parent, view, actions);
    },
  });
  const webMcpBroker = createWebMcpBroker({
    // Site tools and their results are page text: what the broker returns or reports is redacted.
    ...(secrets ? { redact: (value) => secrets.redact(value) } : {}),
    getTab: (tabId) => getBrowserTab(tabId),
    getActiveTabId: (sessionId) => registry.activeTabIdFor(sessionId),
    assertTabAccess: async (tabId, sessionId) => {
      if (!sessionId || registry.ownerOf(tabId) !== sessionId) throw new Error("wrong_conversation");
      const tab = getBrowserTab(tabId);
      if (!tab || !await browserTaskAllowed(tab.view.webContents.getURL())) throw new Error("website_blocked");
    },
    isFrameAllowed: async (frame) => await browserTaskAllowed(frame.url) && ensureWebMcpFramePolicy().checkFrame(frame),
    onActivity: (activity) => {
      const tab = getBrowserTab(activity.tabId);
      if (!tab) return;
      tab.webMcpActivity = [activity, ...(tab.webMcpActivity ?? [])].slice(0, 20);
      sendBrowserState();
    },
    onToolCountChanged: (tabId, count) => {
      const tab = getBrowserTab(tabId);
      if (!tab) return;
      tab.webMcpToolCount = count;
      sendBrowserState();
    },
    onToolsChanged: (tabId, tools) => {
      const tab = getBrowserTab(tabId);
      if (!tab) return;
      tab.webMcpTools = tools;
      tab.webMcpToolCount = tools.length;
      sendBrowserState();
    },
  });


  // While a tab has a live secret placeholder, its requests pause in its debugger and are answered
  // by the interception. Detaching that debugger would let them through unswapped and revoke the
  // placeholder, so the debugger of a tab is only ever detached through detachTabDebugger.
  const secretInterception = secrets ? createSecretInterception({
    secrets,
    // Attaching a debugger before a tab has a document can hang it.
    hasDocument: (candidate) => {
      const tab = getBrowserTab(candidate.tabId);
      return tab === candidate && tab.domReady && !tab.rendererGone && !tab.suspending;
    },
    // Background tabs and the agent's viewport are emulated through the same debugger.
    keepDebugger: (candidate) => {
      const tab = getBrowserTab(candidate.tabId);
      return tab === candidate && (tab.background || Boolean(tab.agentViewport));
    },
  }) : null;
  /** Detaches a tab's debugger, or leaves that to the secret interception while it holds the tab. */
  function detachTabDebugger(tab) {
    const cdp = tab.view.webContents.debugger;
    if (!cdp.isAttached()) return;
    if (secretInterception?.holds(tab)) secretInterception.detachOnRelease(tab);
    else cdp.detach();
  }

  // Only tabs created for this turn can be recycled. Taking control or
  // navigating from the toolbar hands the page back to the person.
  function availableForAgent(tab) {
    const contents = tab.view.webContents;
    return tab.automationProtected && !tab.operation && !tab.suspending && !tab.downloads.size
      && !tab.mediaPlaying && !contents.isDestroyed() && !contents.isCurrentlyAudible();
  }

  function finishBrowserTurn(tab) {
    const temporary = tab.agentTab === "temporary";
    tab.agentTab = null;
    if (temporary && availableForAgent(tab)) closeBrowserTab(tab.tabId);
    else releaseAgentViewport(tab);
  }

  const taskHost = createBrowserTaskHost({
    getTab: getBrowserTab,
    tabsFor: (sessionId) => registry.tabsFor(sessionId).map((item) => getBrowserTab(item.tabId)).filter(Boolean),
    ownerOf: (tabId) => registry.ownerOf(tabId),
    activeFor: (sessionId) => registry.activeTabIdFor(sessionId),
    sleepingTabsFor: (sessionId) => registry.tabsFor(sessionId)
      .map(({ tabId }) => suspendedTabs.get(tabId))
      .filter((saved) => saved?.automatic && !browserTabs.has(saved.id)),
    pendingLookup: (sessionId, url) => registry.tabsFor(sessionId)
      .find(({ tabId }) => restoringLookups.has(tabId) && suspendedTabs.get(tabId)?.url === url)?.tabId,
    resumeLookup,
    isVisible: browserTabVisible,
    enabled: () => browserControlEnabled,
    allowed: browserTaskAllowed,
    openTab: openBrowserTab,
    closeTemporaryTab: (tab) => tab.agentTab === "temporary" && availableForAgent(tab)
      && getBrowserTab(tab.tabId) === tab && closeBrowserTab(tab.tabId) === tab.tabId,
    onTabCreated: (tab, disposition) => {
      if (disposition !== "keep") tab.agentTab = disposition === "temporary" ? "temporary" : "working";
    },
    canReuse: (tab, disposition) => tab.agentTab === (disposition === "temporary" ? "temporary" : "working")
      && !tab.releaseViewportWhenIdle && availableForAgent(tab),
    navigate: (tab, url) => tab.view.webContents.loadURL(url),
    // Pages get files through the intercepted chooser, never the system picker. Run only
    // after the person approved these exact paths: each must be its own real path (no link
    // anywhere in it) to a readable regular file, so what is attached is what they saw.
    checkFiles: async (paths) => {
      for (const file of paths) {
        if (await realpath(file) !== file) throw new Error("not_the_real_path");
        if (!(await lstat(file)).isFile()) throw new Error("not_a_file");
        await access(file, fsConstants.R_OK);
      }
    },
    approveFiles,
    approveCredential,
    secrets,
    secretsEnabled,
    approveSecret,
    valuesEnabled,
    approveValues,
    runValueCommand,
    noteValueFill,
    armSecretSwap: async ({ tabId }) => {
      const tab = getBrowserTab(tabId);
      return Boolean(tab && secretInterception) && await secretInterception.arm(tab);
    },
    changed: (tabId, activity) => {
      const tab = getBrowserTab(tabId);
      if (!tab) return;
      tab.browserTask = activity;
      if (activity.status === "paused" || ["act", "site_tool"].includes(activity.operation)) tab.lookupUrl = null;
      if (activity.status === "running") wakeTab(tab);
      // A takeover hands the page back at the panel's own width.
      if (activity.status === "paused") {
        tab.agentTab = null;
        releaseAgentViewport(tab);
      }
      sendBrowserState();
    },
    siteTools: (args) => webMcpBroker.listTools(args),
    runSiteTool: (args, options) => webMcpBroker.executeTool(args, options),
    inFlight: (tab, since) => [...tab.inFlight.values()].filter((started) => started >= since).length,
    prepare: async (tab, args) => {
      if (args?.pageSize) await setTabPageSize(tab, args.pageSize, "agent");
      return lockAgentViewport(tab);
    },
    onTaskEnd: (tab) => {
      if (getBrowserTab(tab.tabId) !== tab) return;
      if (tab.releaseViewportWhenIdle) {
        tab.releaseViewportWhenIdle = false;
        finishBrowserTurn(tab);
      }
      updateTabActivity(tab);
    },
    inputScale: (tab) => tab.agentViewport && !tab.background ? tab.viewportScale : 1,
    capture: (tab, viewport) => captureAgentViewport(tab, viewport),
  });

  function scheduleWebMcpToolCountRefresh(tabId) {
    if (!tabId || webMcpRefreshTimers.has(tabId)) return;
    const timer = setTimeout(() => {
      webMcpRefreshTimers.delete(tabId);
      void webMcpBroker.refreshTabToolCount(tabId);
    }, 250);
    webMcpRefreshTimers.set(tabId, timer);
  }

  function invalidateWebMcpTab(tab) {
    if (!tab) return;
    taskHost.invalidate(tab.tabId);
    tab.webMcpRevision = (Number.isInteger(tab.webMcpRevision) ? tab.webMcpRevision : 0) + 1;
    tab.webMcpToolCount = 0;
    tab.webMcpTools = [];
    webMcpBroker.invalidateTab(tab.tabId);
  }

  async function setBrowserProxy(proxyInput) {
    const browserSession = ensureBrowserSession();
    const parsed = parseBrowserProxyInput(proxyInput);
    if (parsed) {
      await browserSession.setProxy({ proxyRules: parsed.rules, proxyBypassRules: "<local>" });
    } else {
      await browserSession.setProxy({ mode: "system" });
    }
    browserProxy = parsed;
    // Drop keep-alive connections so existing tabs cannot bypass the new proxy.
    await browserSession.closeAllConnections();
    return browserProxyState();
  }

  app.on("login", (event, _webContents, _details, authInfo, callback) => {
    if (!authInfo?.isProxy || !browserProxy?.username) return;
    event.preventDefault();
    callback(browserProxy.username, browserProxy.password);
  });

  function createBrowserTab(url = "about:blank", { select = true, initializeBlank = true, deferBackground = false, ownerSessionId = null, restoreTabId = null, automationProtected = false, forPerson = false, contentsOptions = /** @type {import("electron").WebContentsViewConstructorOptions} */ ({}) } = {}) {
    // Keep existing documents intact when opening a tab: never evict a page
    // (and its unsaved input or automation handles) to make room for another.
    installBrowserSessionHooks();
    ensureWebMcpFramePolicy();
    const tabId = restoreTabId ?? createBrowserTabId();
    const view = new WebContentsView({
      ...contentsOptions,
      webPreferences: {
        ...contentsOptions.webPreferences,
        backgroundThrottling: false,
        // The agent and policy checks load pages too: a load must never take the
        // keyboard from what the person is typing. Their own navigations focus the page.
        focusOnNavigation: false,
        ...BROWSER_SECURITY_PREFERENCES,
        preload: path.join(__dirname, "browser-content-preload.cjs"),
        partition: BROWSER_SESSION_PARTITION,
      },
    });
    const tab = {
      tabId, view, favicon: null, background: false, automationProtected,
      deferBackground,
      operation: false, suspending: false, mediaPlaying: false, downloads: new Set(),
      domReady: false, emulation: Promise.resolve(),
      // Set from render-process-gone until the next document is ready.
      rendererGone: false,
      // A person can keep a fixed page size even when no task needs the page to paint.
      agentTurn: false,
      externalCdpControl: false,
      throttled: false,
      idleTimer: null,
      memoryTimer: null,
      lookupUrl: null,
      restoringLookup: false,
      agentTab: null,
      releaseViewportWhenIdle: false,
      // AGENT_VIEWPORTS key while the agent controls the tab, the size it was
      // locked at, and the scale its emulation currently draws at inside the
      // panel (1 when not scaled).
      /** @type {string | null} */
      agentViewport: null,
      /** @type {Readonly<import("@openwork/browser-tabs").AgentViewport> | null} */
      agentViewportSize: null,
      agentViewportAwaitsPanel: false,
      // A fixed page size (phone, tablet, desktop) someone picked for this tab.
      // Without one the page shows at the panel's own width, like any website.
      // The person's pick stays until they change it; the agent's ends with its turn.
      /** @type {{ key: string, by: "person" | "agent" } | null} */
      pageSize: null,
      viewportScale: 1,
      agentViewportQueued: false,
      /** @type {((error: Error | null) => void) | null} */
      finishSuspension: null,
      webMcpRevision: 0,
      documentGeneration: 0,
      /** @type {import("@openwork/browser-tabs").BrowserPanelTab["loadError"]} */
      loadError: null,
      /** What the page requested since it opened (origin and path), for checking it against new website rules. */
      requests: new Set(),
      requestsOverflowed: false,
      /** @type {Map<number, number>} Request id -> start time, until it completes or fails. */
      inFlight: new Map(),
      // Set while a page reloads, or is replaced by a blank one, because new website rules restrict it.
      websiteRecheck: false,
      closingRestrictedPage: false,
      webMcpToolCount: 0,
      webMcpTools: [],
      webMcpActivity: [],
    };
    browserTabs.set(tabId, tab);
    if (!restoreTabId) registry.add({ tabId, ownerSessionId });
    view.webContents.on("context-menu", (_event, params) => {
      runDetachedTask("show browser page menu", () => showPageContextMenu(tab, params));
    });
    const onDomReady = () => {
      tab.domReady = true;
      tab.rendererGone = false;
      // A viewport update skipped while the renderer was gone left this set.
      tab.agentViewportQueued = false;
      if (tab.background) emulateBackgroundTab(tab);
      else if (tab.agentViewport) emulateAgentViewport(tab);
      // Updates skipped while the renderer was gone may have left emulation
      // from the background or the agent on this foreground tab.
      else if (view.webContents.debugger.isAttached()) clearLeftoverEmulation(tab);
    };
    view.webContents.once("dom-ready", onDomReady);
    // A dead renderer leaves the contents alive (not destroyed) but without a
    // page view, and Chromium dereferences that missing view when a viewport
    // emulation arrives, crashing the whole app. Stop emulating until a reload
    // brings a new document, then emulate it as on first load.
    view.webContents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
      if (!isMainFrame) phonePasskeys.frameNavigated(processId, routingId);
    });
    view.webContents.on("render-process-gone", () => {
      tabUpdates.schedule(view.webContents);
      phonePasskeys.documentGone(tabId);
      tab.rendererGone = true;
      clearIdleTimer(tab);
      cancelMemoryTimer(tab);
      if (!tab.domReady) return;
      tab.domReady = false;
      view.webContents.once("dom-ready", onDomReady);
    });
    view.webContents.on("media-started-playing", () => { tab.mediaPlaying = true; updateTabActivity(tab); });
    view.webContents.on("media-paused", () => { tab.mediaPlaying = false; updateTabActivity(tab); });
    view.webContents.on("audio-state-changed", () => updateTabActivity(tab));
    view.webContents.on("will-prevent-unload", (event) => {
      // A page new agent permissions restrict cannot keep itself open.
      if (tab.websiteRecheck || tab.closingRestrictedPage) {
        event.preventDefault();
        return;
      }
      // Otherwise do not preventDefault: the page's beforeunload veto must win.
      if (!tab.suspending || browserTabs.get(tabId) !== tab) return;
      tab.suspending = false;
      suspendedTabs.delete(tabId);
      tab.finishSuspension?.(new Error("The page prevented suspension."));
      sendBrowserState();
    });
    // Load about:blank immediately to preempt persistent-session restore.
    // Cookies live on the session object, not the document — they survive this.
    // Callers that load their own page synchronously opt out, because this
    // queued navigation would otherwise abort theirs.
    if (initializeBlank) {
      runDetachedTask("initialize browser tab", () => view.webContents.loadURL("about:blank"));
    }
    view.webContents.setWindowOpenHandler(({ url: targetUrl, disposition }) => {
      tab.lookupUrl = null;
      if (!isHttpUrl(targetUrl)) {
        // A site may open a blank tab during a click, then navigate it after an async step.
        const openerOrigin = view.webContents.mainFrame.origin;
        const inheritedBlank = targetUrl === "about:blank";
        const ownBlob = targetUrl.startsWith("blob:") && URL.parse(targetUrl)?.origin === openerOrigin;
        if (!isHttpUrl(openerOrigin) || (!inheritedBlank && !ownBlob)) return { action: "deny" };
        const address = inheritedBlank ? openerOrigin : targetUrl;
        const decision = websiteDecision(address);
        if (decision.effect === "deny" || (decision.effect === "ask" && !websiteApproved(address))) return { action: "deny" };
      }
      // The shared all-request policy hook checks popup requests too. Never
      // fall back to an external browser when that policy denies a request.
      return { action: "allow", overrideBrowserWindowOptions: { webPreferences: BROWSER_SECURITY_PREFERENCES }, createWindow: (options) => {
        // Electron supplies the opener-linked webContents. Retain it: creating
        // a different one leaves the synchronous window.open handshake waiting.
        const popup = createBrowserTab("about:blank", { select: disposition !== "background-tab", initializeBlank: false, ownerSessionId: registry.ownerOf(tabId), contentsOptions: options });
        taskHost.inheritNavigation(tabId, popup);
        if (disposition === "background-tab" && targetUrl !== "about:blank") runDetachedTask("load background browser popup", () => popup.view.webContents.loadURL(targetUrl));
        return popup.view.webContents;
      } };
    });
    view.webContents.on("did-start-navigation", (_event, targetUrl, isInPlace, isMainFrame) => {
      tabUpdates.schedule(view.webContents);
      if (isMainFrame || !isInPlace) {
        invalidateWebMcpTab(tab);
        sendBrowserState();
      }
      if (!isMainFrame || isInPlace || tab.restoringLookup) return;
      const target = String(targetUrl ?? "");
      // data: loads are internal plumbing (CDP target-marker pages), not
      // user-visible navigations — don't surface the panel for them.
      if (target === "about:blank" || target.startsWith("data:")) return;
      // Intercept openwork:// deep links (e.g. den-auth handoff grants) so
      // in-app browser auth works without the system protocol handler.
      if (target.startsWith("openwork://") || target.startsWith("openwork-dev://")) {
        if (typeof onDeepLink === "function") {
          onDeepLink([target]);
        }
        // Navigate the tab to about:blank to prevent the custom-scheme load
        // from erroring, then hide the panel. Avoid closing the tab
        // synchronously during a navigation event to prevent renderer crashes.
        setTimeout(() => {
          try {
            if (!view.webContents.isDestroyed()) {
              runDetachedTask("clear completed browser handoff", () => view.webContents.loadURL("about:blank"));
            }
            hideBrowserView();
          } catch { /* tab already gone */ }
        }, 200);
        return;
      }
      // Agent-driven CDP navigation can target a tab whose view is detached.
      // If the tab's conversation is on screen, bring the tab on screen,
      // otherwise navigation "succeeds" while the visible tab stays on
      // about:blank (#2015). A tab that belongs to another conversation only
      // becomes that conversation's active tab: it must never steal the
      // screen from what the user is reading.
      const surfacing = registry.surfacingFor(tabId);
      if (surfacing === "foreground" && registry.onScreenTabId() !== tabId) {
        try {
          selectBrowserTab(tabId);
        } catch {
          // The tab may be mid-close; the panel-opened event below still fires.
        }
      } else if (surfacing === "background") {
        registry.select(tabId);
        sendBrowserState();
      }
      sendToRenderer("openwork:browser:panel-opened", { ownerSessionId: registry.ownerOf(tabId) });
    });
    view.webContents.on("did-navigate", (_event, url, status) => {
      tabUpdates.schedule(view.webContents);
      // Only a main-frame commit replaces the document. Aborts and downloads
      // retain its warning; old resource failures cannot affect the new document.
      if (status !== 200 || tab.lookupUrl !== url || tab.documentGeneration > 0) tab.lookupUrl = null;
      tab.documentGeneration += 1;
      phonePasskeys.documentGone(tabId);
      // The old document's placeholders cover the requests it left in flight, then expire.
      secrets?.documentChanged(tabId);
      tab.requests = new Set();
      tab.requestsOverflowed = false;
      tab.websiteRecheck = false;
      // The blank page that replaced a restricted one keeps the blocked page in front.
      if (tab.closingRestrictedPage && url === "about:blank") {
        tab.closingRestrictedPage = false;
        sendBrowserState();
        return;
      }
      tab.closingRestrictedPage = false;
      tab.loadError = null;
      if (registry.onScreenTabId() === tabId) attachActiveBrowserView();
      sendBrowserState();
    });
    view.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      tabUpdates.schedule(view.webContents);
      if (isMainFrame) tab.websiteRecheck = false;
      // Aborts (including downloads and superseded navigations) and iframe
      // failures do not replace the page with a connection error.
      if (!isMainFrame || errorCode === -3) return;
      // The request policy already supplies the actionable reason for a
      // blocked load. Keep that reason instead of calling it a network error.
      if (errorDescription === "ERR_BLOCKED_BY_CLIENT" && tab.loadError && tab.loadError.code !== "page_load_failed") return;
      // A tab opened straight onto a blocked site can fail before the request
      // check finds it: show the same blocked page, not a connection error.
      if (errorDescription === "ERR_BLOCKED_BY_CLIENT" && websiteDecision(validatedURL).effect === "deny" && websiteRules !== null) {
        tab.loadError = blockedSitePage(validatedURL);
        tab.view.setVisible(false);
        sendBrowserState();
        return;
      }
      tab.loadError = {
        code: "page_load_failed",
        message: errorCode === -102
          ? "This site refused the connection. Check that it is running, then reload."
          : errorCode === -106
            ? "You are offline. Check your connection, then reload."
            : "This page could not be loaded. Check the address and your connection, then reload.",
        url: validatedURL,
        errorCode,
        errorDescription,
      };
      // Native views sit above the app renderer. Hide the failed document so
      // the renderer's recovery controls can receive clicks and keyboard input.
      tab.view.setVisible(false);
      sendBrowserState();
    });
    view.webContents.on("did-navigate-in-page", () => tabUpdates.schedule(view.webContents));
    view.webContents.on("page-title-updated", () => tabUpdates.schedule(view.webContents));
    view.webContents.on("page-favicon-updated", (_event, favicons) => {
      tab.favicon = Array.isArray(favicons) ? favicons[0] ?? null : null;
      tabUpdates.schedule(view.webContents);
    });
    view.webContents.on("did-start-loading", () => {
      wakeTab(tab);
      tabUpdates.schedule(view.webContents);
    });
    view.webContents.on("did-stop-loading", () => {
      updateTabActivity(tab);
      tabUpdates.schedule(view.webContents);
      scheduleWebMcpToolCountRefresh(tabId);
    });
    view.webContents.on("focus", () => {
      if (isFocusedBrowserTab(tab)) setShortcutFocus(tabId);
      resetViewportEmulation(view);
    });
    view.webContents.on("before-mouse-event", (_event, mouse) => {
      if (mouse.type !== "mouseDown") return;
      tab.lookupUrl = null;
      phonePasskeys.personActed(tabId);
    });
    view.webContents.on("before-input-event", (event, input) => {
      tab.lookupUrl = null;
      if (input.type === "keyDown") phonePasskeys.personActed(tabId);
      if (input.type === "keyDown" && input.key === "Escape" && !input.alt && !input.control && !input.meta && !input.shift
        && requestPresentationExit(tab)) {
        event.preventDefault();
        return;
      }
      if (!isFocusedBrowserTab(tab)) return;
      setShortcutFocus(tabId);
      handleBrowserShortcut(event, input);
    });
    // Browser-native and CDP key delivery take different paths in Chromium.
    // The page preload's fallback only asks to leave full screen; the same
    // foreground checks apply, and it never grants or resumes browser control.
    view.webContents.on("ipc-message", (event, channel) => {
      if (channel === "openwork:browser:escape" && event.senderFrame === view.webContents.mainFrame) requestPresentationExit(tab);
    });
    view.webContents.once("destroyed", () => {
      // CDP Target.closeTarget and page-initiated close bypass our tab-strip
      // handler; they must release the native parent and owner state too.
      if (browserTabs.get(tabId) === tab) closeBrowserTab(tabId, tab.suspending);
    });
    if (registry.surfacingFor(tabId) === "background") {
      // Silent: the owner is not on screen. Keep the page real while unseen.
      if (select) registry.select(tabId);
      enterBackgroundMode(tab);
      sendBrowserState();
    } else if (select || !registry.onScreenTabId()) {
      selectBrowserTab(tabId);
    } else {
      sendBrowserState();
    }
    if (select) {
      // Explicit opens select their page in the owner's unified panel. Later
      // navigations may keep that panel open, but must not displace an artifact
      // the user selected while a page was loading or refreshing itself.
      sendToRenderer("openwork:browser:panel-opened", {
        ownerSessionId: registry.ownerOf(tabId),
        tab: browserTabToPanelTab(tabId, tab),
        // A page the person opened is for reading, so the panel opens wide enough for it.
        ...(forPerson ? { forPerson: true } : {}),
      });
    }
    const finalUrl = normalizeBrowserUrl(url, "about:blank");
    if (finalUrl !== "about:blank") {
      runDetachedTask("navigate new browser tab", () => (forPerson ? loadForPerson(view, finalUrl) : view.webContents.loadURL(finalUrl)));
    }
    return tab;
  }

  /**
   * A page the person asked for takes the keyboard, as in any browser. A page
   * that changes process commits unfocused, so it takes it again then, but only
   * if they have not moved on: focus() also raises the window over other apps.
   */
  function loadForPerson(view, url) {
    const contents = view.webContents;
    const focusIfUntouched = () => {
      const host = viewHost();
      if (!contents.isDestroyed() && host?.isFocused() && !host.webContents.isFocused()) contents.focus();
    };
    contents.once("did-navigate", focusIfUntouched);
    const loading = contents.loadURL(url).finally(() => contents.removeListener("did-navigate", focusIfUntouched));
    contents.focus();
    return loading;
  }

  function detachBrowserView(view) {
    if (!view) return;
    for (const host of [window(), popOutWindow, backgroundWindow]) {
      try {
        if (host && !host.isDestroyed() && host.contentView.children.includes(view)) {
          host.contentView.removeChildView(view);
        }
      } catch {
        // already removed
      }
    }
  }

  function clearIdleTimer(tab) {
    if (!tab.idleTimer) return;
    clearTimeout(tab.idleTimer);
    tab.idleTimer = null;
  }

  function cancelMemoryTimer(tab) {
    if (tab.memoryTimer) clearTimeout(tab.memoryTimer);
    tab.memoryTimer = null;
  }

  function wakeTab(tab, showing = false) {
    cancelMemoryTimer(tab);
    clearIdleTimer(tab);
    if (!tab.throttled || tab.view.webContents.isDestroyed()) return;
    tab.throttled = false;
    tab.view.webContents.setBackgroundThrottling(false);
    if (!showing && !browserTabVisible(tab.tabId) && (tab.agentTurn || registry.surfacingFor(tab.tabId) === "background")) {
      enterBackgroundMode(tab);
    }
  }

  function idleTab(tab) {
    const contents = tab.view.webContents;
    return !tab.externalCdpControl && !tab.operation && !tab.suspending
      && !browserTabVisible(tab.tabId) && !taskHost.stateFor(tab.tabId).controller
      && !contents.isLoading() && !tab.downloads.size && !tab.mediaPlaying && !contents.isCurrentlyAudible();
  }

  function canUnloadLookup(tab) {
    const contents = tab.view.webContents;
    return tab.lookupUrl && !tab.agentTurn && !tab.agentTab && !tab.pageSize
      && !tab.loadError && tab.domReady && !tab.rendererGone && getBrowserTab(tab.tabId) === tab
      && !contents.isDestroyed() && !contents.isDevToolsOpened()
      && !contents.navigationHistory.canGoBack() && !contents.navigationHistory.canGoForward()
      && contents.getURL() === tab.lookupUrl && pageText(tab.lookupUrl) === tab.lookupUrl
      && taskHost.stateFor(tab.tabId).status === "idle" && idleTab(tab);
  }

  function scheduleMemorySaver(tab) {
    if (!canUnloadLookup(tab)) return cancelMemoryTimer(tab);
    if (tab.memoryTimer) return;
    const timer = setTimeout(async () => {
      try {
        if (!canUnloadLookup(tab)) return;
        if (tab.inFlight.size || tab.view.webContents.isBeingCaptured()) {
          tab.memoryTimer = null;
          scheduleMemorySaver(tab);
          return;
        }
        const clean = await tab.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{
          code: `document.contentType === "text/html" && !document.querySelector('iframe, frame, object, embed, input, textarea, select, [contenteditable], [role="textbox"], [role="dialog"], video, audio') &&
            !document.scrollingElement?.scrollTop && !document.scrollingElement?.scrollLeft &&
            !window.opener && document.designMode === "off"`,
        }]);
        if (clean !== true || tab.memoryTimer !== timer || !canUnloadLookup(tab) || tab.inFlight.size || tab.view.webContents.isBeingCaptured()) return;
        await suspendPage(tab, true);
      } catch {
        tab.lookupUrl = null;
      } finally {
        if (tab.memoryTimer === timer) tab.memoryTimer = null;
      }
    }, memoryDelayMs);
    tab.memoryTimer = timer;
  }

  function updateTabActivity(tab) {
    const contents = tab.view.webContents;
    if (getBrowserTab(tab.tabId) !== tab || contents.isDestroyed() || tab.rendererGone) return;
    if (!idleTab(tab)) return wakeTab(tab);
    scheduleMemorySaver(tab);
    if (tab.throttled || tab.idleTimer) return;
    tab.idleTimer = setTimeout(() => {
      tab.idleTimer = null;
      if (getBrowserTab(tab.tabId) !== tab || contents.isDestroyed() || tab.rendererGone || !idleTab(tab)) return;
      tab.throttled = true;
      contents.setBackgroundThrottling(true);
      exitBackgroundMode(tab);
      releaseEmptyBackgroundWindow();
    }, idleDelayMs);
  }

  function backgroundBrowserWindow() {
    if (!backgroundWindow || backgroundWindow.isDestroyed()) {
      backgroundWindow = new BrowserWindow({
        ...BACKGROUND_TAB_VIEWPORT,
        show: false,
        paintWhenInitiallyHidden: true,
        focusable: false,
        skipTaskbar: true,
        webPreferences: { backgroundThrottling: false, sandbox: true },
      });
    }
    return backgroundWindow;
  }

  function releaseEmptyBackgroundWindow() {
    if (!backgroundWindow) return;
    if (!backgroundWindow.isDestroyed() && backgroundWindow.contentView.children.length > 0) return;
    if (!backgroundWindow.isDestroyed()) backgroundWindow.destroy();
    backgroundWindow = null;
  }

  // A tab whose conversation is not on screen must still behave like a real
  // page for the agent driving it: lay out at a real viewport, accept typing as
  // a focused page, and paint so CDP screenshots work. Park it in a never-shown
  // window: detached views stop painting, and every child of the main window's
  // contentView paints above OpenWork, regardless of its child index or bounds.
  // Moving the same view preserves the document and CDP target.
  function enterBackgroundMode(tab) {
    // A task's blank consent tab has no document to paint or observe. Attaching
    // its uninitialized widget to a hidden host can crash Electron on Linux.
    // Keep it detached until its approved first navigation has completed.
    if (!tab || tab.background || tab.throttled || tab.view.webContents.isDestroyed()) return;
    detachBrowserView(tab.view);
    if (tab.deferBackground) return;
    tab.background = true;
    const viewport = tab.agentViewport ? tab.agentViewportSize : BACKGROUND_TAB_VIEWPORT;
    tab.view.setBounds({ x: 0, y: 0, width: viewport.width, height: viewport.height });
    backgroundBrowserWindow().contentView.addChildView(tab.view);
    if (tab.domReady) emulateBackgroundTab(tab);
  }

  function queueBrowserTabEmulation(tab, label, operation) {
    const isOwned = () => browserTabs.get(tab.tabId) === tab && !tab.view.webContents.isDestroyed();
    // Emulating a tab whose renderer is gone crashes Electron's main process
    // (see render-process-gone in createBrowserTab), so a dead tab is not
    // current. Detaching the debugger is still safe: use `isOwned` for that.
    const isCurrent = () => isOwned() && !tab.rendererGone && !tab.view.webContents.isCrashed();
    const execute = () => { if (isCurrent()) return operation(isCurrent, isOwned); };
    const emulation = tab.emulation.then(execute, execute);
    tab.emulation = emulation;
    runDetachedTask(label, () => emulation);
  }

  function emulateBackgroundTab(tab) {
    const cdp = tab.view.webContents.debugger;
    queueBrowserTabEmulation(tab, "emulate background browser tab", async (isCurrent) => {
      if (!tab.background) return;
      if (!cdp.isAttached()) cdp.attach("1.3");
      // Off screen the view is already the agent's size, so it draws unscaled.
      const commands = tab.agentViewport
        ? [...agentViewportEmulationCommands(tab.agentViewportSize, 1, process.versions.chrome), { method: "Emulation.setFocusEmulationEnabled", params: { enabled: true } }]
        : backgroundTabEmulationCommands();
      for (const { method, params } of commands) {
        if (!isCurrent() || !tab.background) return;
        await cdp.sendCommand(method, params);
      }
      tab.viewportScale = 1;
    });
  }

  function exitBackgroundMode(tab) {
    if (!tab || !tab.background) return;
    tab.background = false;
    const webContents = tab.view.webContents;
    detachBrowserView(tab.view);
    if (webContents.isDestroyed()) return;
    const cdp = webContents.debugger;
    queueBrowserTabEmulation(tab, "restore foreground browser tab", async (isCurrent, isOwned) => {
      if (tab.background || !cdp.isAttached()) return;
      try {
        for (const { method, params } of foregroundTabEmulationCommands()) {
          if (!isCurrent() || tab.background) return;
          await cdp.sendCommand(method, params);
        }
      } finally {
        if (isOwned() && !tab.background && !tab.agentViewport) detachTabDebugger(tab);
      }
    });
    if (tab.agentViewport) emulateAgentViewport(tab);
  }

  // While the agent controls a tab it lays out at one fixed size, drawn scaled
  // to fit the panel like Chrome's device mode. Resizing the panel then only
  // rescales the page, so what the agent observed stays valid. The person's own
  // browsing, and a takeover, fit the panel as before.
  function agentViewportPlacement(tab) {
    if (!tab.agentViewport || !lastBrowserBounds) return null;
    return fitAgentViewport(tab.agentViewportSize, lastBrowserBounds);
  }

  function emulateAgentViewport(tab) {
    // Panel resizes arrive every frame; one queued update reads the latest bounds.
    if (tab.view.webContents.isDestroyed() || tab.agentViewportQueued) return;
    tab.agentViewportQueued = true;
    const cdp = tab.view.webContents.debugger;
    queueBrowserTabEmulation(tab, "emulate agent browser viewport", async (isCurrent) => {
      tab.agentViewportQueued = false;
      if (tab.background || !tab.agentViewport || !tab.domReady) return;
      if (!cdp.isAttached()) cdp.attach("1.3");
      const scale = agentViewportPlacement(tab)?.scale ?? 1;
      for (const { method, params } of agentViewportEmulationCommands(tab.agentViewportSize, scale, process.versions.chrome)) {
        if (!isCurrent() || tab.background || !tab.agentViewport) return;
        await cdp.sendCommand(method, params);
        // Agent input converts with the scale Chromium now draws at.
        if (method === "Emulation.setDeviceMetricsOverride") tab.viewportScale = scale;
      }
      sendBrowserState();
    });
  }

  /**
   * Lock a tab to its picked page size, or to the panel's width when none is
   * picked; resolves once it is applied. A failed emulation leaves the page at
   * the panel's size rather than failing the agent's operation.
   */
  function lockAgentViewport(tab, { forAgent = true } = {}) {
    if (forAgent) {
      tab.agentTurn = true;
      wakeTab(tab);
    }
    const key = tab.pageSize?.key ?? DEFAULT_PAGE_SIZE;
    const resized = tab.agentViewport !== key;
    const bounds = browserTabVisible(tab.tabId) ? lastBrowserBounds : null;
    if (resized) {
      tab.agentViewport = key;
      // `panel` keeps the page's current size, so taking the tab rescales
      // nothing. A page off screen takes the panel's size when it is shown.
      tab.agentViewportSize = lockedAgentViewport(key, bounds);
      tab.agentViewportAwaitsPanel = Boolean(tab.agentViewportSize.fitsPanel && !bounds);
    }
    if (tab.agentTurn && !bounds && !tab.background) enterBackgroundMode(tab);
    else if (resized) {
      if (tab.background) enterBackgroundSize(tab);
      else {
        placeOnScreenView(tab);
        emulateAgentViewport(tab);
      }
    }
    if (resized) sendBrowserState();
    return tab.emulation.catch(() => {});
  }

  /**
   * Pick a fixed page size for a tab, or `panel` for the normal website view.
   * The person's page reloads when phone changes, because sites choose their
   * phone layout from the first request's user agent; the agent's next
   * navigation loads with it.
   */
  async function setTabPageSize(tab, key, by) {
    const wasMobile = Boolean(tab.agentViewportSize?.mobile);
    tab.pageSize = key === DEFAULT_PAGE_SIZE ? null : { key, by };
    if (tab.pageSize) await lockAgentViewport(tab, { forAgent: by === "agent" });
    else releaseAgentViewport(tab, { keepPersonSize: false });
    const contents = tab.view.webContents;
    if (by === "person" && wasMobile !== Boolean(tab.agentViewportSize?.mobile) && !contents.isDestroyed() && contents.getURL()) contents.reload();
  }

  /**
   * Hand a tab back at the panel's own width when the agent's turn ends or the
   * person takes over. A size the person picked for the tab stays.
   */
  function releaseAgentViewport(tab, { keepPersonSize = true } = {}) {
    tab.agentTurn = false;
    updateTabActivity(tab);
    if (tab.background && registry.surfacingFor(tab.tabId) === "foreground") {
      exitBackgroundMode(tab);
      releaseEmptyBackgroundWindow();
    }
    if (keepPersonSize && tab.pageSize?.by === "person") return;
    const wasMobile = Boolean(tab.agentViewportSize?.mobile);
    tab.pageSize = null;
    if (!tab.agentViewport) return;
    tab.agentViewport = null;
    tab.agentViewportSize = null;
    tab.agentViewportAwaitsPanel = false;
    tab.viewportScale = 1;
    if (tab.background) enterBackgroundSize(tab);
    else if (!tab.view.webContents.isDestroyed()) {
      placeOnScreenView(tab);
      const cdp = tab.view.webContents.debugger;
      queueBrowserTabEmulation(tab, "release agent browser viewport", async (isCurrent, isOwned) => {
        if (tab.background || tab.agentViewport || !cdp.isAttached()) return;
        try {
          for (const { method, params } of [
            { method: "Emulation.setTouchEmulationEnabled", params: { enabled: false } },
            { method: "Emulation.setUserAgentOverride", params: { userAgent: "" } },
            ...foregroundTabEmulationCommands(),
          ]) {
            if (!isCurrent() || tab.background || tab.agentViewport) return;
            await cdp.sendCommand(method, params);
          }
        } finally {
          if (isOwned() && !tab.background && !tab.agentViewport) detachTabDebugger(tab);
        }
      });
      if (wasMobile && keepPersonSize && tab.view.webContents.getURL()) tab.view.webContents.reload();
    }
    sendBrowserState();
  }

  /**
   * Undo every emulation the background or the agent sets, then detach, for a
   * foreground tab whose renderer came back after updates were skipped.
   */
  function clearLeftoverEmulation(tab) {
    const cdp = tab.view.webContents.debugger;
    queueBrowserTabEmulation(tab, "clear leftover browser tab emulation", async (isCurrent, isOwned) => {
      if (tab.background || tab.agentViewport || !cdp.isAttached()) return;
      try {
        for (const { method, params } of [
          { method: "Emulation.setTouchEmulationEnabled", params: { enabled: false } },
          { method: "Emulation.setUserAgentOverride", params: { userAgent: "" } },
          ...foregroundTabEmulationCommands(),
        ]) {
          if (!isCurrent() || tab.background || tab.agentViewport) return;
          await cdp.sendCommand(method, params);
        }
      } finally {
        if (isOwned() && !tab.background && !tab.agentViewport) detachTabDebugger(tab);
      }
    });
  }

  /** A background tab's view and emulation follow its current viewport. */
  function enterBackgroundSize(tab) {
    const viewport = tab.agentViewport ? tab.agentViewportSize : BACKGROUND_TAB_VIEWPORT;
    tab.view.setBounds({ x: 0, y: 0, width: viewport.width, height: viewport.height });
    if (tab.domReady) {
      if (!tab.agentViewport) {
        const cdp = tab.view.webContents.debugger;
        queueBrowserTabEmulation(tab, "clear agent device emulation", async () => {
          if (!tab.background || !cdp.isAttached()) return;
          await cdp.sendCommand("Emulation.setTouchEmulationEnabled", { enabled: false });
          await cdp.sendCommand("Emulation.setUserAgentOverride", { userAgent: "" });
        });
      }
      emulateBackgroundTab(tab);
    }
  }

  /** Size the on-screen tab's native view: the whole panel, or its fitted agent viewport. */
  function placeOnScreenView(tab) {
    const host = viewHost();
    if (!lastBrowserBounds || !host || !host.contentView.children.includes(tab.view)) return;
    tab.view.setBounds(agentViewportPlacement(tab)?.bounds ?? lastBrowserBounds);
  }

  /**
   * A copy of the page as the panel draws it. Null when the page is not drawing,
   * as in a window that is out of sight, or was resized meanwhile.
   */
  async function captureDrawnPage(tab) {
    const placement = () => JSON.stringify([tab.background, tab.viewportScale, tab.view.getBounds()]);
    const started = placement();
    const contents = tab.view.webContents;
    let timer;
    try {
      const image = await Promise.race([
        contents.executeJavaScriptInIsolatedWorld(1001, [{ code: DRAWN_FRAMES }]).then(() => contents.capturePage()),
        new Promise((resolve) => { timer = setTimeout(resolve, DRAWN_PAGE_WAIT_MS); }),
      ]);
      return image && placement() === started ? image : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The agent's screenshot in page coordinates, whatever scale the panel draws
   * the page at. Chromium's own screenshot shows a scaled page at full size for
   * a moment, so the page on screen would jump: it is copied as drawn instead,
   * unless it is drawn too small to read.
   */
  async function captureAgentViewport(tab, viewport) {
    const cdp = tab.view.webContents.debugger;
    if (!tab.agentViewport || !cdp.isAttached()) return null;
    const full = async () => {
      const { data } = await cdp.sendCommand("Page.captureScreenshot", { format: "png" });
      return nativeImage.createFromBuffer(Buffer.from(data, "base64"));
    };
    try {
      await tab.emulation;
      const scaled = !tab.background && tab.viewportScale < 1;
      const drawn = scaled ? await captureDrawnPage(tab) : null;
      const readable = drawn && drawn.getSize().width >= viewport.width * READABLE_SCALE;
      // Out of sight, the first screenshot after a resize misses part of the page.
      if (scaled && !drawn) await full();
      const image = readable ? drawn : await full();
      return image.resize({ width: viewport.width, height: viewport.height }).toPNG({ scaleFactor: 1 });
    } catch {
      return null;
    }
  }

  /**
   * Escape pressed inside the on-screen page of a full-screen conversation
   * returns focus to OpenWork and asks the renderer to leave full screen.
   * Only the exact foreground tab of the presented conversation qualifies.
   */
  function requestPresentationExit(tab) {
    const owner = registry.ownerOf(tab.tabId);
    if (browserPresentation?.mode !== "fullscreen" || browserPresentation.sessionId !== owner
      || registry.visibleSessionId() !== owner || registry.onScreenTabId() !== tab.tabId || !browserViewVisible
      || getBrowserTab(tab.tabId) !== tab || tab.view.webContents.isDestroyed()
      || !window()?.contentView.children.includes(tab.view)) return false;
    browserPresentation = null;
    window()?.webContents.focus();
    sendToRenderer("openwork:browser:presentation-exit", { sessionId: owner, tabId: tab.tabId });
    return true;
  }

  function setBrowserPresentation(input) {
    const mode = input && typeof input === "object" ? input.mode : null;
    if (!["hidden", "floating", "side", "fullscreen"].includes(mode)) return false;
    const sessionId = normalizeSessionId(input.sessionId);
    browserPresentation = sessionId === registry.visibleSessionId() ? { sessionId, mode } : null;
    return browserPresentation !== null;
  }

  function setVisibleSession(sessionId) {
    const previous = registry.visibleSessionId();
    const next = registry.setVisibleSession(sessionId);
    if (next === previous) return next;
    browserPresentation = null;
    shortcutFocus = null;
    hideBrowserView();
    sendBrowserState();
    return next;
  }

  function viewHostZoomFactor() {
    try {
      const factor = viewHost()?.webContents.getZoomFactor();
      return Number.isFinite(factor) && factor > 0 ? factor : 1;
    } catch {
      return 1;
    }
  }

  function invalidateBrowserBounds() {
    lastBrowserBounds = null;
    lastBrowserZoomFactor = null;
    placeOffscreenBrowserViews();
    return false;
  }

  function clampBrowserBounds(bounds) {
    const host = viewHost();
    if (!host || host.isDestroyed()) return null;
    const right = bounds.x + bounds.width;
    const bottom = bounds.y + bounds.height;
    if (![bounds.x, bounds.y, right, bottom].every(Number.isFinite)) return null;
    const [width, height] = host.getContentSize();
    const x = Math.max(0, bounds.x);
    const y = Math.max(0, bounds.y);
    const clippedRight = Math.min(width, right);
    const clippedBottom = Math.min(height, bottom);
    if (clippedRight <= x || clippedBottom <= y) return null;
    return { x, y, width: clippedRight - x, height: clippedBottom - y };
  }

  /** `target` names the window that measured these bounds: "window" for the popped-out browser. */
  function acceptBrowserBounds(bounds, target) {
    if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite)
      || bounds.width <= 0 || bounds.height <= 0) return invalidateBrowserBounds();
    const popOut = target === "window";
    if (popOut && (!popOutWindow || popOutWindow.isDestroyed())) return invalidateBrowserBounds();
    pageInPopOut = popOut;
    const currentZoom = viewHostZoomFactor();
    // Unstamped callers retain the existing CSS-pixel IPC contract. The stamp
    // is the app window's zoom; the popped-out window has its own.
    const zoom = popOut || bounds.zoomFactor === undefined ? currentZoom : bounds.zoomFactor;
    if (!Number.isFinite(zoom) || zoom <= 0 || Math.abs(zoom - currentZoom) > 1e-6) return invalidateBrowserBounds();
    // Round edges (not width/height) so the far edge has no sub-pixel seam.
    const x = Math.round(bounds.x * zoom);
    const y = Math.round(bounds.y * zoom);
    lastBrowserBounds = clampBrowserBounds({
      x,
      y,
      width: Math.round((bounds.x + bounds.width) * zoom) - x,
      height: Math.round((bounds.y + bounds.height) * zoom) - y,
    });
    if (!lastBrowserBounds) return invalidateBrowserBounds();
    lastBrowserZoomFactor = currentZoom;
    return true;
  }

  // Automation clients (docs shots, screenshot skills, Playwright) attach to a
  // tab over CDP and emulate a viewport with Emulation.setDeviceMetricsOverride.
  // Chromium keeps that emulated size after the client disconnects, so the page
  // keeps laying out for e.g. 1440x900 inside a 400px panel and shows up
  // clipped. Only a DevTools session that owns an override can drop it: take a
  // brief session of our own, set a disabled (zero) override, then clear it.
  // Call this on user-driven moments only — panel show, tab select, focus —
  // so a capture in progress is not disturbed by background navigation.
  function resetViewportEmulation(view) {
    const webContents = view?.webContents;
    if (!webContents || webContents.isDestroyed()) return;
    // A background tab's viewport is ours on purpose; it is restored when the
    // tab comes back on screen.
    const tab = tabForView(view);
    if (!tab?.domReady || tab.background || tab.suspending) return;
    const cdp = webContents.debugger;
    queueBrowserTabEmulation(tab, "reset browser viewport emulation", async (isCurrent, isOwned) => {
      if (tab.background || tab.suspending || cdp.isAttached()) return;
      cdp.attach("1.3");
      try {
        await cdp.sendCommand("Emulation.setDeviceMetricsOverride", {
          width: 0,
          height: 0,
          deviceScaleFactor: 0,
          mobile: false,
        });
        if (!isCurrent() || tab.background || tab.suspending) return;
        await cdp.sendCommand("Emulation.clearDeviceMetricsOverride");
      } finally {
        if (isOwned() && !tab.background) detachTabDebugger(tab);
      }
    });
  }

  // Selecting a conversation can precede its panel by several frames, or the
  // panel can stay closed. A detached agent page stops painting and leaves
  // captureScreenshot pending, blocking every subsequent action on that tab.
  function placeOffscreenBrowserViews(keepView = null) {
    for (const tab of browserTabs.values()) {
      if (tab.view === keepView) continue;
      if (tab.agentTurn || registry.surfacingFor(tab.tabId) === "background") enterBackgroundMode(tab);
      else if (tab.background) exitBackgroundMode(tab);
      else detachBrowserView(tab.view);
      updateTabActivity(tab);
    }
    releaseEmptyBackgroundWindow();
  }

  function resizeActiveBrowserView() {
    const tab = getBrowserTab();
    // Bounds have already been validated and clipped by acceptBrowserBounds.
    // A divider drag should not reapply visibility or revisit every other tab.
    if (!tab || tab.background || tab.agentViewportAwaitsPanel || showsErrorPage(tab)
      || !browserTabVisible(tab.tabId)) {
      attachActiveBrowserView();
      return;
    }
    const placement = agentViewportPlacement(tab);
    tab.view.setBounds(placement?.bounds ?? lastBrowserBounds);
    if (placement && placement.scale !== tab.viewportScale) emulateAgentViewport(tab);
  }

  function attachActiveBrowserView() {
    const host = viewHost();
    if (!host || !browserViewVisible) return;
    if (!lastBrowserBounds || lastBrowserZoomFactor !== viewHostZoomFactor()) {
      invalidateBrowserBounds();
      sendToRenderer("openwork:browser:bounds-invalidated");
      return;
    }
    const cachedBounds = lastBrowserBounds;
    lastBrowserBounds = clampBrowserBounds(cachedBounds);
    if (!lastBrowserBounds) {
      invalidateBrowserBounds();
      sendToRenderer("openwork:browser:bounds-invalidated");
      return;
    }
    if (["x", "y", "width", "height"].some(key => cachedBounds[key] !== lastBrowserBounds[key])) {
      // The host changed placement outside a bounds IPC. Clear both renderer
      // caches so returning to the same CSS rectangle still sends fresh bounds.
      sendToRenderer("openwork:browser:bounds-invalidated");
    }
    const tab = getBrowserTab();
    if (!tab) {
      placeOffscreenBrowserViews();
      const id = registry.onScreenTabId();
      const saved = suspendedTabs.get(id);
      if (saved?.automatic && !saved.restoreFailed) runDetachedTask("restore idle browser tab", async () => {
        if (browserViewVisible && registry.onScreenTabId() === id && suspendedTabs.get(id)?.automatic) await resumeLookup(id);
      });
      return;
    }
    wakeTab(tab, true);
    exitBackgroundMode(tab);
    tab.view.setVisible(!showsErrorPage(tab));
    placeOffscreenBrowserViews(tab.view);
    // A `panel` page the agent took while it was off screen lays out at the
    // panel's size once, rather than being drawn scaled for the whole turn.
    const adopted = tab.agentViewportAwaitsPanel;
    if (adopted) {
      tab.agentViewportSize = lockedAgentViewport(tab.agentViewport, lastBrowserBounds);
      tab.agentViewportAwaitsPanel = false;
    }
    // Size before attaching so a restored view never flashes at stale bounds.
    tab.view.setBounds(agentViewportPlacement(tab)?.bounds ?? lastBrowserBounds);
    if (!host.contentView.children.includes(tab.view)) {
      // The same view moves between windows, so the page keeps its document.
      detachBrowserView(tab.view);
      host.contentView.addChildView(tab.view);
    }
    if (tab.agentViewport && (adopted || agentViewportPlacement(tab)?.scale !== tab.viewportScale)) emulateAgentViewport(tab);
  }

  function selectBrowserTab(tabId) {
    const tab = browserTabs.get(tabId);
    if (!tab) throw new Error(`Unknown browser tab: ${tabId}`);
    if (tab.suspending) throw new Error("Browser tab is suspending.");
    hideContextMenu();
    registry.select(tabId);
    if (registry.surfacingFor(tabId) === "foreground") attachActiveBrowserView();
    sendBrowserState();
    return tab;
  }

  function closeBrowserTab(tabId = registry.onScreenTabId(), preserve = false, reason = undefined, { deferNativeClose = false } = {}) {
    const tab = getBrowserTab(tabId);
    if (!registry.has(tabId)) return null;
    taskHost.invalidate(tabId, { closed: true, reason });
    phonePasskeys.tabClosed(tabId);
    if (tab) { clearIdleTimer(tab); cancelMemoryTimer(tab); }
    // A closed, destroyed or suspended tab sends nothing more for a secret.
    secrets?.tabClosed(tabId);
    if (tab && secretInterception) runDetachedTask("end secret interception for a closed tab", () => secretInterception.release(tab));
    if (!preserve) suspendedTabs.delete(tabId);
    if (menuRequest?.tabId === tabId) hideContextMenu();
    const wasOnScreen = registry.onScreenTabId() === tabId;
    if (tab) {
      tab.background = false;
      tab.finishSuspension?.(preserve ? null : new Error("Browser tab was closed."));
      detachBrowserView(tab.view);
    }
    webMcpBroker.invalidateTab(tabId);
    const refreshTimer = webMcpRefreshTimers.get(tabId);
    if (refreshTimer) clearTimeout(refreshTimer);
    webMcpRefreshTimers.delete(tabId);
    browserTabs.delete(tabId);
    const removed = preserve ? null : registry.remove(tabId);
    if (wasOnScreen) {
      if (registry.onScreenTabId()) {
        attachActiveBrowserView();
      } else {
        hideBrowserView();
      }
    }
    if (removed && !removed.ownerHasTabs) {
      sendToRenderer("openwork:browser:panel-closed", { ownerSessionId: removed.tab.ownerSessionId });
    }
    const closeContents = () => {
      try {
        if (tab && !tab.view.webContents.isDestroyed()) tab.view.webContents.close({ waitForBeforeUnload: false });
      } catch { /* already destroyed */ }
    };
    if (deferNativeClose) setImmediate(closeContents);
    else closeContents();
    releaseEmptyBackgroundWindow();
    sendBrowserState();
    return tabId;
  }

  function isFocusedBrowserTab(tab) {
    return browserViewVisible && registry.onScreenTabId() === tab.tabId
      && !tab.view.webContents.isDestroyed() && tab.view.webContents.isFocused()
      && tab.view.getVisible() && viewHost()?.contentView.children.includes(tab.view);
  }

  function hasBrowserShortcutFocus() {
    const tab = getBrowserTab();
    if (tab && isFocusedBrowserTab(tab)) setShortcutFocus(tab.tabId);
    if (!shortcutFocus || shortcutFocus.visibleSessionId !== registry.visibleSessionId()) return false;
    // A last-tab close leaves a short-lived browser context so T can recover it
    // and a held/repeated W cannot accidentally close the application window.
    // Keyboard focus on an inactive tab-strip button still belongs to that
    // browser tab, even if an artifact currently occupies the native viewport.
    return shortcutFocus.tabId === null || registry.has(shortcutFocus.tabId);
  }

  function setShortcutFocus(tabId) {
    if (!registry.has(tabId) || registry.surfacingFor(tabId) !== "foreground") { shortcutFocus = null; return; }
    if (shortcutFocus?.tabId === tabId && shortcutFocus.visibleSessionId === registry.visibleSessionId()) return;
    shortcutFocus = { ownerSessionId: registry.ownerOf(tabId), visibleSessionId: registry.visibleSessionId(), tabId };
  }

  function closeUserBrowserTab(tabId = registry.onScreenTabId()) {
    if (!registry.has(tabId)) return null;
    const tab = getBrowserTab(tabId);
    const saved = tab && !tab.view.webContents.isDestroyed()
      ? browserTabToPanelTab(tabId, tab) : suspendedTabs.get(tabId);
    const ownerSessionId = registry.ownerOf(tabId);
    const focus = shortcutFocus?.ownerSessionId === ownerSessionId ? shortcutFocus : null;
    if (saved && (saved.url === "about:blank" || isHttpUrl(saved.url))) {
      closedTabs.push({ url: saved.url, ownerSessionId });
      closedTabs = closedTabs.slice(-MAX_CLOSED_BROWSER_TABS);
    }
    const result = closeBrowserTab(tabId);
    if (focus) {
      const nextId = registry.onScreenTabId();
      shortcutFocus = { ...focus, tabId: nextId && registry.ownerOf(nextId) === ownerSessionId ? nextId : null };
    }
    return result;
  }

  async function reopenClosedBrowserTab() {
    if (reopeningTab || !hasBrowserShortcutFocus()) return;
    const focus = shortcutFocus;
    const saved = closedTabs.slice().reverse().find((entry) => entry.ownerSessionId === focus.ownerSessionId);
    if (!saved) return;
    reopeningTab = true;
    try {
      await checkBrowserPolicy({ url: saved.url });
      // Focus, owner cleanup, or a conversation switch may change while policy
      // is checked. A stale shortcut must not resurrect a deleted owner's page.
      if (shortcutFocus !== focus || registry.visibleSessionId() !== focus.visibleSessionId || !closedTabs.includes(saved)) return;
      // Use the ordinary manual-open path. Target the new tab immediately,
      // before its asynchronous navigation: W must never fall through to Close
      // Window while loading. A later reload/navigation owns its own document.
      const tab = createBrowserTab(saved.url, { initializeBlank: false, ownerSessionId: saved.ownerSessionId });
      closedTabs = closedTabs.filter((entry) => entry !== saved);
      shortcutFocus = { ...focus, tabId: tab.tabId };
      focusBrowserShortcutTarget();
    } catch (error) {
      if (shortcutFocus === focus && window() && !window().isDestroyed()) {
        await dialog.showMessageBox(window(), {
          type: "error", message: "Could not reopen browser tab",
          detail: error instanceof Error ? error.message : "Try again after checking browser availability and your organization's policy.",
        });
      }
    } finally {
      reopeningTab = false;
    }
  }

  function focusBrowserShortcutTarget() {
    const tab = getBrowserTab();
    if (tab && shortcutFocus?.tabId === tab.tabId && browserViewVisible && tab.view.getVisible() && viewHost()?.contentView.children.includes(tab.view)) tab.view.webContents.focus();
    else window()?.webContents.focus();
  }

  function closeFocusedBrowserTab(host = window()) {
    // In the popped-out browser Close means the tab, wherever focus is, as in any browser.
    if (host && host === popOutWindow) return closeUserBrowserTab() !== null;
    if (host !== window() || !hasBrowserShortcutFocus()) return false;
    if (shortcutFocus.tabId) closeUserBrowserTab(shortcutFocus.tabId);
    focusBrowserShortcutTarget();
    return true;
  }

  function handleBrowserShortcut(event, input) {
    const primary = process.platform === "darwin" ? input.meta && !input.control : input.control && !input.meta;
    const key = input.key?.toLowerCase();
    if (!primary || input.alt || input.shift || (key !== "w" && key !== "t") || !hasBrowserShortcutFocus()) return false;
    // Cancel both Chromium delivery and Electron menu accelerators synchronously.
    event.preventDefault();
    if (input.type !== "keyDown" || input.isAutoRepeat) return true;
    if (key === "w") closeFocusedBrowserTab();
    else runDetachedTask("reopen browser tab", reopenClosedBrowserTab);
    return true;
  }

  // A phone passkey code waits while its window is hidden or minimized.
  function followWindowVisibility(host) {
    const refresh = () => phonePasskeys.refresh();
    host.on("show", refresh);
    host.on("hide", refresh);
    host.on("minimize", refresh);
    host.on("restore", refresh);
  }

  function registerWindowShortcuts(host) {
    followWindowVisibility(host);
    host.webContents.on("before-input-event", (event, input) => {
      if (host !== window()) return;
      if (input.type === "keyDown" && (input.key === "Tab" || input.key === "Escape")) shortcutFocus = null;
      handleBrowserShortcut(event, input);
    });
    host.webContents.on("did-start-navigation", (_event, _url, _inPlace, isMainFrame) => {
      if (host === window() && isMainFrame) shortcutFocus = null;
    });
    host.webContents.on("did-navigate", () => {
      // Only a committed main-frame document replaces the container. A started
      // navigation may be canceled and rerouted to the browser by the host.
      if (host === window()) closePresentedBrowser();
    });
    host.webContents.on("render-process-gone", () => {
      if (host === window()) closePresentedBrowser();
    });
  }

  function requireTabOwner(tabId, sessionId) {
    if (!registry.has(tabId) || (sessionId !== null && !normalizeSessionId(sessionId)) || registry.ownerOf(tabId) !== sessionId) {
      throw new Error("Browser tab owner mismatch or unknown tab.");
    }
  }

  async function suspendBrowserTab(tabId) {
    const tab = browserTabs.get(tabId);
    const mainWindow = window();
    const check = () => {
      if (!tab || browserTabs.get(tabId) !== tab || tab.view.webContents.isDestroyed()) throw new Error("Unknown browser tab.");
      if (tab.automationProtected || tab.operation || tab.suspending) throw new Error("Browser tab is protected or busy. Release task protection before suspending.");
      if (tab.view.webContents.isLoading() || tab.downloads.size || tab.mediaPlaying || tab.view.webContents.isCurrentlyAudible()) {
        throw new Error("Browser tab is loading, downloading, or playing media.");
      }
    };
    check();
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Browser window is unavailable.");
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "warning", title: "Suspend browser tab?", message: "Suspend browser tab?",
      detail: "Form input, scroll position, and page history will be lost. Reload opens the saved URL, not the current document. Only suspend if you are willing to lose this page state.",
      buttons: ["Cancel", "Suspend"], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 1) return null;
    check();
    return suspendPage(tab, false);
  }

  function suspendPage(tab, automatic) {
    const { tabId } = tab;
    suspendedTabs.set(tabId, { ...browserTabToPanelTab(tabId, tab), automatic, status: "suspended", canGoBack: false, canGoForward: false });
    tab.suspending = true;
    sendBrowserState();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Browser tab is still waiting to close.")), BROWSER_TARGET_RESOLVE_TIMEOUT_MS);
      tab.finishSuspension = (error) => {
        clearTimeout(timer);
        tab.finishSuspension = null;
        if (error) reject(error); else resolve(tabId);
      };
      try { tab.view.webContents.close({ waitForBeforeUnload: true }); }
      catch (error) {
        tab.suspending = false;
        suspendedTabs.delete(tabId);
        tab.finishSuspension(error);
        sendBrowserState();
      }
    });
  }

  function resumeLookup(id, forNavigation = false) {
    const pending = restoringLookups.get(id);
    if (pending) return pending;
    const live = browserTabs.get(id);
    if (live) return Promise.resolve(live);
    const restore = restoreBrowserTab(id, false, forNavigation).then(({ tab }) => tab).finally(() => restoringLookups.delete(id));
    restoringLookups.set(id, restore);
    return restore;
  }

  // Known live contents can identify their target without replacing the document
  // with a marker. Task protection is held by the page until explicit release.
  async function restoreBrowserTab(tabId, protect = false, forNavigation = false) {
    const saved = suspendedTabs.get(tabId);
    const live = browserTabs.get(tabId);
    if (live?.suspending || live?.operation) throw new Error("Browser tab is busy.");
    if (!live && !saved) throw new Error("Unknown browser tab.");
    const tab = live ?? createBrowserTab("about:blank", {
      initializeBlank: false, ownerSessionId: registry.ownerOf(tabId), restoreTabId: tabId, automationProtected: protect || saved.automationProtected,
      select: !saved?.automatic,
    });
    if (!live && saved.automatic) {
      if (!forNavigation) tab.lookupUrl = saved.url;
      tab.restoringLookup = true;
    }
    const wasProtected = tab.automationProtected;
    tab.operation = true;
    wakeTab(tab);
    if (protect) tab.automationProtected = true;
    sendBrowserState();
    try {
      if (!live) await tab.view.webContents.loadURL(forNavigation ? "about:blank" : saved.url);
      if (!tab.domReady) await new Promise((resolve, reject) => {
        const contents = tab.view.webContents;
        const finish = () => {
          clearTimeout(timer);
          contents.removeListener("dom-ready", finish);
          contents.removeListener("destroyed", finish);
          if (tab.domReady && !contents.isDestroyed()) resolve(undefined);
          else reject(new Error("Browser tab did not become ready."));
        };
        const timer = setTimeout(finish, BROWSER_TARGET_RESOLVE_TIMEOUT_MS);
        contents.once("dom-ready", finish);
        contents.once("destroyed", finish);
      });
      await tab.emulation;
      if (browserTabs.get(tabId) !== tab) throw new Error("Browser tab was closed.");
      let handle = null;
      if (protect) {
        const cdp = tab.view.webContents.debugger;
        const attached = cdp.isAttached();
        try {
          if (!attached) cdp.attach("1.3");
          const { targetInfo } = await cdp.sendCommand("Target.getTargetInfo");
          if (!targetInfo?.targetId) throw new Error("Could not resolve built-in browser CDP target.");
          handle = {
            provider: "builtin", browser_url: cdpBrowserUrl(), target_id: targetInfo.targetId,
            tab_id: tabId, url: pageText(tab.view.webContents.getURL()), owner_session_id: registry.ownerOf(tabId),
            visible: registry.surfacingFor(tabId) === "foreground",
          };
        } finally {
          if (!attached && !tab.view.webContents.isDestroyed()) detachTabDebugger(tab);
        }
      }
      if (browserTabs.get(tabId) !== tab) throw new Error("Browser tab was closed.");
      if (protect) { tab.lookupUrl = null; tab.externalCdpControl = true; }
      suspendedTabs.delete(tabId);
      return { tab, handle };
    } catch (error) {
      if (browserTabs.get(tabId) === tab) {
        if (!live) {
          saved.restoreFailed = true;
          closeBrowserTab(tabId, true);
        }
        else tab.automationProtected = wasProtected;
      }
      throw error;
    } finally {
      tab.restoringLookup = false;
      tab.operation = false;
      updateTabActivity(tab);
      sendBrowserState();
    }
  }

  function closeAllBrowserTabs(remember = false) {
    if (!remember) { closedTabs = []; shortcutFocus = null; }
    const closedTabIds = registry.list().map((tab) => tab.tabId);
    for (const tabId of closedTabIds) {
      if (remember) closeUserBrowserTab(tabId); else closeBrowserTab(tabId);
    }
    return closedTabIds;
  }

  function closeSessionBrowserTabs(sessionId) {
    // Missing/malformed ownership must never become a request to close shared
    // tabs or the currently visible conversation.
    const ownerSessionId = normalizeSessionId(sessionId);
    if (!ownerSessionId) return [];
    closedTabs = closedTabs.filter((entry) => entry.ownerSessionId !== ownerSessionId);
    if (shortcutFocus?.ownerSessionId === ownerSessionId) shortcutFocus = null;
    const closedTabIds = registry.list()
      .filter((tab) => tab.ownerSessionId === ownerSessionId)
      .map((tab) => tab.tabId);
    for (const tabId of closedTabIds) closeBrowserTab(tabId);
    // The app closes a conversation's tabs when that conversation is deleted: its secrets go with it.
    secrets?.clearSession(ownerSessionId);
    return closedTabIds;
  }

  function reorderBrowserTabs(tabIds) {
    registry.reorder(tabIds);
    sendBrowserState();
    return listBrowserTabs();
  }

  function sendBrowserState() {
    tabUpdates.flush();
  }

  /**
   * Attach the browser view to the window that shows it.
   * @param {object} bounds — { x, y, width, height }
   * @param {object} [opts]
   * @param {string | null} [opts.sessionId] - the conversation whose panel is showing
   * @param {string} [opts.target] - "window" when the popped-out browser measured `bounds`
   */
  function attachBrowserView(bounds, { sessionId, target } = {}) {
    if (!window() || !acceptBrowserBounds(bounds, target)) return false;
    browserViewVisible = true;
    if (sessionId !== undefined) {
      const previous = registry.visibleSessionId();
      if (registry.setVisibleSession(sessionId) !== previous) {
        browserPresentation = null;
        shortcutFocus = null;
        hideContextMenu();
      }
    }
    const view = getActiveBrowserView();
    attachActiveBrowserView();
    resetViewportEmulation(view);
    sendBrowserState();
    return true;
  }

  function hideBrowserView(preserveShortcutFocus = false) {
    if (!preserveShortcutFocus && shortcutFocus?.tabId) shortcutFocus = null;
    hideContextMenu();
    browserViewVisible = false;
    invalidateBrowserBounds();
    // A phone passkey code is shown only over its visible tab.
    phonePasskeys.refresh();
  }

  // A new thread's first message makes it a conversation. Its pages go with it
  // and stay on screen, so nothing leaves the window or reloads on the way.
  function claimDraftTabs(sessionId) {
    const onScreen = registry.visibleSessionId() === DRAFT_OWNER_KEY;
    phonePasskeys.ownerRenamed(registry.reassignOwner(DRAFT_OWNER_KEY, sessionId), sessionId);
    if (onScreen) registry.setVisibleSession(sessionId);
    closedTabs = closedTabs.map((entry) => (entry.ownerSessionId === DRAFT_OWNER_KEY ? { ...entry, ownerSessionId: sessionId } : entry));
    if (shortcutFocus?.ownerSessionId === DRAFT_OWNER_KEY) shortcutFocus = null;
    sendBrowserState();
    return true;
  }

  /** The app's renderer draws the popped-out window, so it cannot outlive that document. */
  function closePresentedBrowser() {
    hideBrowserView();
    if (popOutWindow && !popOutWindow.isDestroyed()) popOutWindow.close();
  }

  /** The renderer just opened the browser's own window; the page moves in once it reports bounds. */
  function adoptPopOutWindow(child) {
    popOutWindow = child;
    followWindowVisibility(child);
    // Follow the window's edge during a drag; the renderer's measurement catches up.
    child.on("resize", () => {
      const tab = getBrowserTab();
      if (!pageInPopOut || popOutWindow !== child || !lastBrowserBounds || !tab) return;
      const [width, height] = child.getContentSize();
      lastBrowserBounds = { ...lastBrowserBounds, width: width - lastBrowserBounds.x, height: height - lastBrowserBounds.y };
      placeOnScreenView(tab);
    });
    child.once("close", () => {
      if (popOutWindow !== child) return;
      // Closing a window would take its views with it; every page lives on.
      for (const { view } of browserTabs.values()) {
        if (child.contentView.children.includes(view)) child.contentView.removeChildView(view);
      }
      popOutWindow = null;
      if (!pageInPopOut) return;
      pageInPopOut = false;
      hideBrowserView(true);
    });
    sendToRenderer("openwork:browser:bounds-invalidated");
  }

  function destroyBrowserView() {
    linkChoiceRequest?.finish(null);
    closePresentedBrowser();
    browserPresentation = null;
    menuShowSerial += 1;
    closeAllBrowserTabs();
    browserTabs.clear();
    suspendedTabs.clear();
    registry.clear();
    if (backgroundWindow && !backgroundWindow.isDestroyed()) backgroundWindow.destroy();
    backgroundWindow = null;
    lastBrowserBounds = null;
    sendBrowserState();
  }

  function normalizeSessionId(value) {
    return typeof value === "string" && value.trim() ? value : null;
  }

  function registerIpc(ipcMain) {
    ipcMain.on("openwork:browser:shortcut-focus", (event, tabId) => {
      const contents = window()?.webContents;
      if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) return;
      setShortcutFocus(tabId);
    });
    function authorizeManualNavigation(event) {
      const contents = window()?.webContents;
      if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) throw new Error("Use the browser toolbar to navigate.");
      const tabId = registry.onScreenTabId();
      if (tabId && registry.ownerOf(tabId) !== registry.visibleSessionId()) throw new Error("Select this conversation first.");
      const tab = getBrowserTab(tabId);
      if (tab) { tab.agentTab = null; tab.lookupUrl = null; }
      taskHost.manualNavigation(tabId);
    }
    function isMainRenderer(event) {
      const contents = window()?.webContents;
      return !!contents && event.sender === contents && event.senderFrame === contents.mainFrame;
    }
    ipcMain.handle("openwork:browser:show", (event, bounds, sessionId, target) => {
      if (!isMainRenderer(event)) return false;
      return attachBrowserView(bounds, { target, ...(sessionId === undefined ? {} : { sessionId: normalizeSessionId(sessionId) }) });
    });
    ipcMain.handle("openwork:browser:hide", (event, options) => {
      if (!isMainRenderer(event)) return false;
      return hideBrowserView(options?.preserveShortcutFocus === true);
    });
    ipcMain.handle("openwork:browser:setVisibleSession", (event, sessionId) => {
      if (!isMainRenderer(event)) return false;
      return setVisibleSession(normalizeSessionId(sessionId));
    });
    ipcMain.handle("openwork:browser:claimDraftTabs", (event, sessionId) => {
      const owner = normalizeSessionId(sessionId);
      if (!isMainRenderer(event) || !owner) return false;
      return claimDraftTabs(owner);
    });
    ipcMain.handle("openwork:browser:presentation", (event, input) => {
      if (!isMainRenderer(event)) return false;
      return setBrowserPresentation(input);
    });
    ipcMain.handle("openwork:browser:focusWindow", (event) => {
      if (!isMainRenderer(event) || !popOutWindow || popOutWindow.isDestroyed()) return false;
      popOutWindow.show();
      popOutWindow.focus();
      return true;
    });
    ipcMain.handle("openwork:browser:openUrl", (_event, url, provider, options) => (
      openBrowserUrlForAutomation(url, provider, {
        ownerSessionId: normalizeSessionId(options && typeof options === "object" ? options.sessionId : null),
      })
    ));
    ipcMain.handle("openwork:browser:navigate", (event, url) => {
      authorizeManualNavigation(event);
      getActiveWebContents(); // Reject navigation while suspension is pending.
      const view = getActiveBrowserView()
        ?? createBrowserTab("about:blank", { select: true, ownerSessionId: registry.visibleSessionId() }).view;
      runDetachedTask("navigate browser tab", () => loadForPerson(view, normalizeBrowserUrl(url)));
    });
    ipcMain.handle("openwork:browser:back", (event) => {
      authorizeManualNavigation(event);
      const webContents = getActiveWebContents();
      if (webContents?.canGoBack()) webContents.goBack();
    });
    ipcMain.handle("openwork:browser:forward", (event) => {
      authorizeManualNavigation(event);
      const webContents = getActiveWebContents();
      if (webContents?.canGoForward()) webContents.goForward();
    });
    ipcMain.handle("openwork:browser:reload", (event) => {
      authorizeManualNavigation(event);
      const webContents = getActiveWebContents();
      const failure = getBrowserTab()?.loadError;
      if (failure?.code === "page_load_failed" || failure?.code === "blocked_by_organization") {
        runDetachedTask("retry browser page", () => webContents?.loadURL(failure.url));
      } else {
        webContents?.reload();
      }
    });
    ipcMain.handle("openwork:browser:bounds", (event, bounds, target) => {
      if (!isMainRenderer(event)) return false;
      const accepted = acceptBrowserBounds(bounds, target);
      if (accepted) resizeActiveBrowserView();
      phonePasskeys.refresh();
      return accepted;
    });
    ipcMain.handle("openwork:browser:state", () => ({
      ...browserStatePayload(true),
      nativeViews: browserNativeViews(),
      backgroundWindowCount: Number(Boolean(backgroundWindow && !backgroundWindow.isDestroyed())),
      backgroundWindowVisible: Boolean(backgroundWindow && !backgroundWindow.isDestroyed() && backgroundWindow.isVisible()),
      popOutAboveOthers: Boolean(popOutWindow && !popOutWindow.isDestroyed() && popOutWindow.isAlwaysOnTop()),
      visibleWindowCount: BrowserWindow.getAllWindows().filter((host) => host.isVisible()).length,
    }));
    ipcMain.handle("openwork:browser:createTab", (_event, url, sessionId) => {
      const target = typeof url === "string" && url.trim() ? url : BROWSER_NEW_TAB_URL;
      const ownerSessionId = sessionId === undefined ? registry.visibleSessionId() : normalizeSessionId(sessionId);
      const tab = createBrowserTab(target, { select: true, ownerSessionId, forPerson: true });
      return { tabId: tab.tabId };
    });
    ipcMain.handle("openwork:browser:closeTab", (_event, tabId) => closeUserBrowserTab(tabId == null ? undefined : String(tabId)));
    ipcMain.handle("openwork:browser:suspendTab", (_event, tabId) => suspendBrowserTab(tabId));
    ipcMain.handle("openwork:browser:restoreTab", async (_event, tabId, sessionId) => {
      requireTabOwner(tabId, sessionId);
      return (await restoreBrowserTab(tabId, true)).handle;
    });
    ipcMain.handle("openwork:browser:releaseTab", (_event, tabId, sessionId) => {
      requireTabOwner(tabId, sessionId);
      const tab = browserTabs.get(tabId);
      if (tab?.operation || tab?.suspending) throw new Error("Browser tab is busy.");
      if (tab) {
        tab.automationProtected = false;
        tab.externalCdpControl = false;
        updateTabActivity(tab);
      }
      sendBrowserState();
      return { tabId, released: true };
    });
    ipcMain.handle("openwork:browser:closeSessionTabs", (_event, sessionId) => closeSessionBrowserTabs(sessionId));
    ipcMain.handle("openwork:browser:selectTab", async (_event, tabId) => {
      const id = String(tabId ?? "");
      if (suspendedTabs.get(id)?.automatic) await resumeLookup(id);
      else if (!browserTabs.has(id) && suspendedTabs.has(id)) await restoreBrowserTab(id);
      const tab = selectBrowserTab(id);
      resetViewportEmulation(tab.view);
      return tab.tabId;
    });
    ipcMain.handle("openwork:browser:reorderTabs", (_event, tabIds) => reorderBrowserTabs(tabIds));
    ipcMain.handle("openwork:webmcp:frame-policy", (event) => {
      const tab = [...browserTabs.values()].find((candidate) => candidate.view.webContents === event.sender);
      if (!tab || !event.senderFrame) {
        return { allowed: false, originKeyed: false, reason: "unknown_browser_frame" };
      }
      return ensureWebMcpFramePolicy().checkFrame(event.senderFrame);
    });
    ipcMain.handle("openwork:browser:setProxy", (_event, proxy) => setBrowserProxy(proxy));
    // The app says when the member's rules may have changed. It can only make
    // the browser stricter itself (null keeps pages closed while it verifies
    // them); the rules are read from the local OpenWork server, never taken
    // from the window, so a script in the window cannot loosen them.
    let websiteRulesRead = 0;
    ipcMain.handle("openwork:browser:setAgentPermissionRules", async (event, rules) => {
      if (event.sender !== window()?.webContents || event.senderFrame !== window()?.webContents.mainFrame) return false;
      const read = ++websiteRulesRead;
      // Rules the app reports keep pages closed until verified: that only makes it stricter.
      if (rules === null || (Array.isArray(rules) && rules.length > 0)) setWebsiteRules(null);
      if (rules === null) return true;
      // The local server may still be starting: try for about half a minute.
      for (let attempt = 0; attempt < 20 && read === websiteRulesRead; attempt++) {
        try {
          const verified = await readWebsiteRules?.();
          if (read !== websiteRulesRead || !Array.isArray(verified)) return false;
          setWebsiteRules(verified.filter((rule) => rule?.action === "webfetch"
            && typeof rule.resource === "string" && ["allow", "ask", "deny"].includes(rule.effect) && typeof rule.source === "string"));
          return true;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 1_500));
        }
      }
      return false;
    });
    ipcMain.handle("openwork:browser:setControlEnabled", (event, enabled) => {
      if (event.sender !== window()?.webContents || event.senderFrame !== window()?.webContents.mainFrame) return false;
      browserControlEnabled = enabled === true;
      if (!browserControlEnabled) for (const tab of browserTabs.values()) taskHost.pause(tab.tabId, "Browser control disabled");
      return browserControlEnabled;
    });
    ipcMain.handle("openwork:browser:setPhonePasskeysEnabled", (event, enabled) => {
      if (!isMainRenderer(event)) return false;
      return phonePasskeys.setEnabled(enabled === true);
    });
    ipcMain.handle("openwork:browser:setTabPageSize", async (event, tabId, key) => {
      const tab = typeof tabId === "string" ? browserTabs.get(tabId) : null;
      if (!isMainRenderer(event) || !tab || typeof key !== "string" || !Object.hasOwn(AGENT_VIEWPORTS, key)) return false;
      await setTabPageSize(tab, key, "person");
      return true;
    });
    // The agent stepped back for the person, who then wrote to it again: that
    // message hands the conversation's tabs back, so the new turn can use them.
    ipcMain.handle("openwork:browser:startAgentTurn", (event, sessionId) => {
      const owner = normalizeSessionId(sessionId);
      if (!isMainRenderer(event) || !owner || !browserControlEnabled) return false;
      const tabs = registry.tabsFor(owner);
      for (const item of tabs) {
        const tab = browserTabs.get(item.tabId);
        if (tab) tab.releaseViewportWhenIdle = false;
      }
      const paused = tabs.find((item) => taskHost.stateFor(item.tabId).status === "paused");
      if (!paused) return false;
      return taskHost.resume(paused.tabId);
    });
    ipcMain.handle("openwork:browser:endAgentTurn", (event, sessionId) => {
      const owner = normalizeSessionId(sessionId);
      if (!isMainRenderer(event) || !owner) return false;
      for (const item of registry.tabsFor(owner)) {
        const tab = browserTabs.get(item.tabId);
        if (!tab) continue;
        // Session status can settle before the last load or screenshot.
        // Keep the view painting until that request returns the tab.
        if (taskHost.stateFor(item.tabId).controller) tab.releaseViewportWhenIdle = true;
        else finishBrowserTurn(tab);
      }
      return true;
    });
    ipcMain.handle("openwork:browser:tabContextMenu", (_event, tabId, point) => showBrowserTabContextMenu(tabId, point));
    ipcMain.handle("openwork:browser:chooseLinkDestination", (event, id, destination) => {
      const contents = window()?.webContents;
      if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) return false;
      if (!linkChoiceRequest || linkChoiceRequest.id !== id) return false;
      if (destination !== null && destination !== "openwork" && destination !== "external") return false;
      return linkChoiceRequest.finish(destination);
    });
    ipcMain.on("openwork:browser:linkClick", (event, payload) => {
      const contents = window()?.webContents;
      if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) return;
      const url = payload?.url;
      if (typeof url !== "string" || !isHttpUrl(url) || url.length > 32_768) return;
      const parsed = new URL(url);
      if (parsed.username || parsed.password || /[\u0000-\u001f\u007f]/.test(url)) return;
      // A second activation must not replace the link the open dialog names.
      if (linkChoiceRequest) return;
      const ownerSessionId = normalizeSessionId(payload.sessionId) ?? registry.visibleSessionId();
      const sourceFrame = event.senderFrame;
      let navigated = false;
      let cancelChoice = () => {};
      const isCurrent = () => !navigated && !contents.isDestroyed() && window()?.webContents === contents
        && contents.mainFrame === sourceFrame;
      const cleanup = () => {
        contents.removeListener("did-start-navigation", invalidate);
        contents.removeListener("destroyed", destroyed);
      };
      const open = (external) => runDetachedTask("open clicked browser link", () => handleMenuChoice(
        { source: "link", url, ownerSessionId }, external ? "open-external" : "open-builtin", isCurrent,
      ).finally(cleanup));
      const cancel = () => {
        navigated = true;
        cancelChoice();
      };
      const invalidate = (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) cancel();
      };
      const destroyed = () => cancel();
      contents.on("did-start-navigation", invalidate);
      contents.on("destroyed", destroyed);
      if (payload.ask === true) {
        const id = `link_${++linkChoiceCounter}`;
        cancelChoice = () => { if (linkChoiceRequest?.id === id) linkChoiceRequest.finish(null); };
        linkChoiceRequest = {
          id,
          finish(destination) {
            if (linkChoiceRequest?.id !== id) return false;
            linkChoiceRequest = null;
            sendToRenderer("openwork:browser:link-open-request", null);
            if (destination === null || !isCurrent()) { cleanup(); return false; }
            open(destination === "external");
            return true;
          },
        };
        sendToRenderer("openwork:browser:link-open-request", { id, url });
      } else {
        open(payload.external === true);
      }
    });
    ipcMain.on("openwork:browser:linkContextMenu", (event, payload) => {
      const mainContents = window()?.webContents;
      if (event.sender !== mainContents || event.senderFrame !== mainContents?.mainFrame) return;
      if (!payload || typeof payload !== "object") return;
      const showing = showLinkContextMenu(payload);
      runDetachedTask("show link context menu", () => showing);
    });
    ipcMain.handle("openwork:browser:destroy", () => destroyBrowserView());
    ipcMain.on("openwork:menu-overlay:dismiss", () => hideContextMenu());
    ipcMain.on("openwork:webmcp:tools-changed", (event) => {
      const tab = [...browserTabs.values()].find((candidate) => candidate.view.webContents === event.sender);
      if (!tab) return;
      // The page relays this after a debounce, so it routinely arrives after a
      // listing that already saw the same registrations. It is not a new
      // document: only navigation bumps the revision. Listed handles stay
      // valid, and execution revalidates each tool's live descriptor digest
      // before running it, so a changed or removed tool still fails as
      // stale_tool while an unchanged one runs.
      scheduleWebMcpToolCountRefresh(tab.tabId);
    });
  }

  return {
    liveTabCount: () => browserTabs.size,
    adoptPopOutWindow,
    closeFocusedBrowserTab,
    registerWindowShortcuts,
    destroy: destroyBrowserView,
    isMainWindowAllowedNavigation,
    browserTask: (args, options) => taskHost.request(args, options),
    registerIpc,
    routeBlockedMainWindowNavigation,
  };
}
