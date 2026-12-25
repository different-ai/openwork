// Passkeys from a phone or tablet (WebAuthn hybrid transport) for the
// built-in browser, behind the `browserPhonePasskeys` feature.
//
// Chromium implements the whole hybrid ceremony: it generates the
// request-bound QR secret, tunnels to the phone, checks Bluetooth proximity,
// verifies the origin and relying party, and resolves the page's
// navigator.credentials promise. OpenWork only shows Chromium's own `FIDO:/`
// payload as a QR code, next to the tab that asked, and lets the person cancel.
// OpenWork never generates a QR payload, never sees or stores phone secrets,
// and never approves anything: approval happens on the phone.
//
// Stock Electron (through 45.x) does not expose hybrid transport to apps, so
// these events never fire there and nothing changes. The events consumed here
// are the ones proposed upstream in electron/electron#55427. That proposal has
// no request id, progress events or cancel(); they are used when present. See
// docs/features/browser-phone-passkeys/README.md. Hybrid is only configured for a request
// while a listener is attached, so the listeners are attached only while the
// feature is on.
//
// This module does not import Electron so it can be tested in plain Node.

export const PHONE_PASSKEY_REQUEST_EVENT = "webauthn-hybrid-request";
export const PHONE_PASSKEY_UPDATE_EVENT = "webauthn-hybrid-request-updated";
export const PHONE_PASSKEY_COMPLETED_EVENT = "webauthn-hybrid-request-completed";

// caBLE v2 QR payloads are "FIDO:/" followed by base-10 digits. Chromium's
// payload is a few hundred digits; anything else is not Chromium's.
const QR_PAYLOAD = /^FIDO:\/\d{1,1000}$/;
// A host name, with the trailing dot Chromium keeps when the page has one.
const RELYING_PARTY_ID = /^(?=.{1,254}$)[a-z0-9-]+(\.[a-z0-9-]+)*\.?$/i;
const LOOPBACK_HOST = /^((.+\.)?localhost\.?|127\.0\.0\.1|\[::1\])$/;
const UPDATE_STATES = new Set(["phone-connected", "advert-received", "ready", "bluetooth-off", "bluetooth-permission-denied"]);

/** The origins WebAuthn runs in: https, or http on a loopback host. */
export function isPasskeyOrigin(origin) {
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.origin !== origin) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOOPBACK_HOST.test(url.hostname);
}

function frameKey(frame) {
  if (!frame || typeof frame !== "object") return null;
  try {
    const { processId, routingId } = frame;
    return Number.isInteger(processId) && Number.isInteger(routingId) ? `${processId}:${routingId}` : null;
  } catch { return null; }
}

/** Whether a frame was removed or replaced. Electron throws on some reads of a disposed frame. */
function frameGone(frame) {
  try { return frame.detached === true || frame.isDestroyed?.() === true; } catch { return true; }
}

function topOriginOf(frame) {
  try { return typeof frame.top?.origin === "string" ? frame.top.origin : null; } catch { return null; }
}

/**
 * @param {object} options
 * @param {() => import("node:events").EventEmitter | null} options.getSession The built-in browser's session.
 * @param {(frame: unknown) => { tabId: string } | null} options.tabForFrame The browser tab a frame belongs to, or null.
 * @param {(tabId: string) => string | null | undefined} options.ownerOf The conversation that owns a tab now.
 * @param {(tabId: string) => boolean} options.isTabOnScreen Whether the person is looking at that tab now.
 * @param {() => boolean} [options.isAvailable] Whether this computer may offer a phone at all.
 * @param {() => unknown} [options.sheetHost] The window the browser page is in now; the sheet reopens when it changes.
 * @param {(tabId: string) => void} [options.onRequested] A page in this tab now waits for the person's phone.
 * @param {() => void} [options.onShown] The person is shown a request's code for the first time.
 * @param {(view: PhonePasskeyView, actions: { cancel: () => void, failed: () => void }) => PhonePasskeySheet} options.openSheet
 */
export function createBrowserPhonePasskeys({ getSession, tabForFrame, ownerOf, isTabOnScreen, isAvailable = () => true, sheetHost = () => null, onRequested = () => {}, onShown = () => {}, openSheet }) {
  // At most one request per tab: a tab shows one code.
  /** @type {Map<string, PhonePasskeyRequest>} */
  const requests = new Map();
  // Requests started per live frame and not yet reported complete. Electron
  // posts completion, so a page that aborts and asks again can start its new
  // request first; that late completion must not end the new one.
  /** @type {Map<string, { frame: object, open: number }>} */
  const started = new Map();
  // Tabs whose code the person cancelled, until they act on the page again:
  // a page asking in a loop must not keep reopening it.
  const dismissedTabs = new Set();
  let attachedSession = null;

  const isCurrent = (request) => requests.get(request.tabId) === request;

  function viewOf(request) {
    return {
      relyingPartyId: request.relyingPartyId,
      requestType: request.requestType,
      origin: request.origin,
      topOrigin: request.topOrigin,
      qrCode: request.qrCode,
      state: request.state,
    };
  }

  function closeSheet(request) {
    const { sheet } = request;
    request.sheet = null;
    sheet?.close();
  }

  function show(request) {
    request.opening = true;
    let sheet = null;
    try {
      sheet = openSheet(viewOf(request), { cancel: () => dismiss(request), failed: () => cancel(request) });
    } catch (error) {
      console.error("[browser] could not show the phone passkey code", error instanceof Error ? error.name : "error");
    }
    request.opening = false;
    // It may have ended while the window was being made.
    if (!sheet || !isCurrent(request)) { sheet?.close(); cancel(request); return; }
    request.sheet = sheet;
    request.sheetHost = sheetHost();
    request.sheetState = request.state;
    if (request.shown) return;
    request.shown = true;
    onShown();
  }

  function showOrHide(request) {
    if (!isCurrent(request) || request.opening) return;
    // The request keeps running while its tab is away; its code comes back with the tab.
    if (!isTabOnScreen(request.tabId)) { closeSheet(request); return; }
    if (request.sheet && request.sheetHost !== sheetHost()) closeSheet(request);
    if (!request.sheet) show(request);
    else if (request.sheetState !== request.state) {
      // refresh() runs on every browser state change; redraw only on a new state.
      request.sheetState = request.state;
      request.sheet.update(viewOf(request));
    }
  }

  function end(request) {
    if (!isCurrent(request)) return;
    requests.delete(request.tabId);
    closeSheet(request);
  }

  function cancel(request) {
    if (!isCurrent(request)) return;
    end(request);
    // Electron builds with cancel() end the WebAuthn request, and the page
    // gets NotAllowedError. Without it the request stays open until the
    // page's timeout; with its code closed it can no longer be scanned here.
    try { request.cancel?.(); } catch { /* request already finished */ }
  }

  function dismiss(request) {
    if (!isCurrent(request)) return;
    dismissedTabs.add(request.tabId);
    cancel(request);
  }

  function dropGoneFrames() {
    for (const [key, entry] of started) if (frameGone(entry.frame)) started.delete(key);
    for (const request of [...requests.values()]) if (frameGone(request.frame)) end(request);
  }

  function onRequest(_event, details) {
    if (!details || typeof details !== "object") return;
    const { relyingPartyId, requestType, qrCode, frame } = details;
    const key = frameKey(frame);
    if (!key || frameGone(frame)) return;
    const entry = started.get(key) ?? { frame, open: 0 };
    entry.open += 1;
    started.set(key, entry);
    if (typeof qrCode !== "string" || !QR_PAYLOAD.test(qrCode)) return;
    if (requestType !== "get" && requestType !== "create") return;
    if (typeof relyingPartyId !== "string" || !RELYING_PARTY_ID.test(relyingPartyId)) return;
    const origin = typeof frame.origin === "string" ? frame.origin : "";
    if (!isPasskeyOrigin(origin)) return;
    const tabId = tabForFrame(frame)?.tabId;
    if (!tabId || dismissedTabs.has(tabId)) return;
    const previous = requests.get(tabId);
    if (previous) cancel(previous);
    const topOrigin = topOriginOf(frame);
    /** @type {PhonePasskeyRequest} */
    const request = {
      requestId: typeof details.requestId === "string" && details.requestId ? details.requestId : null,
      frame,
      frameKey: key,
      tabId,
      ownerSessionId: ownerOf(tabId) ?? null,
      relyingPartyId: relyingPartyId.toLowerCase(),
      requestType,
      origin,
      topOrigin: topOrigin && topOrigin !== origin ? topOrigin : null,
      qrCode,
      state: "waiting",
      cancel: typeof details.cancel === "function" ? details.cancel : null,
      opening: false,
      shown: false,
      sheet: null,
      sheetState: null,
      sheetHost: null,
    };
    requests.set(tabId, request);
    onRequested(tabId);
    showOrHide(request);
  }

  /** The request an event is about, by its id or its frame. Never by site: two tabs can ask for the same one. */
  function find(details) {
    const id = typeof details?.requestId === "string" && details.requestId ? details.requestId : null;
    const key = id ? null : frameKey(details?.frame);
    return [...requests.values()].find((request) => (id ? request.requestId === id : key !== null && request.frameKey === key)) ?? null;
  }

  function onUpdate(_event, details) {
    const request = find(details);
    if (!request || !UPDATE_STATES.has(details.state)) return;
    request.state = details.state;
    showOrHide(request);
  }

  function onCompleted(_event, details) {
    // A completion without a frame means its frame is gone, and so is any request from it.
    dropGoneFrames();
    const request = find(details);
    const key = frameKey(details?.frame);
    const entry = key ? started.get(key) : null;
    if (entry) {
      entry.open -= 1;
      if (entry.open <= 0) started.delete(key);
      else if (request && !request.requestId) return;
    }
    if (request) end(request);
  }

  function setEnabled(enabled) {
    if (enabled && isAvailable()) {
      if (attachedSession) return true;
      const browserSession = getSession();
      if (!browserSession) return false;
      browserSession.on(PHONE_PASSKEY_REQUEST_EVENT, onRequest);
      browserSession.on(PHONE_PASSKEY_UPDATE_EVENT, onUpdate);
      browserSession.on(PHONE_PASSKEY_COMPLETED_EVENT, onCompleted);
      attachedSession = browserSession;
      return true;
    }
    if (attachedSession) {
      attachedSession.removeListener(PHONE_PASSKEY_REQUEST_EVENT, onRequest);
      attachedSession.removeListener(PHONE_PASSKEY_UPDATE_EVENT, onUpdate);
      attachedSession.removeListener(PHONE_PASSKEY_COMPLETED_EVENT, onCompleted);
      attachedSession = null;
    }
    // Turning the feature off cancels what is in flight.
    for (const request of [...requests.values()]) cancel(request);
    started.clear();
    dismissedTabs.clear();
    return false;
  }

  return {
    setEnabled,
    /** Call when tabs, conversations, windows or panel visibility change. */
    refresh() {
      dropGoneFrames();
      for (const request of [...requests.values()]) {
        // A tab handed to another conversation takes its request with it.
        if ((ownerOf(request.tabId) ?? null) !== request.ownerSessionId) cancel(request);
        else showOrHide(request);
      }
    },
    /** A draft became a conversation: the same person keeps the same pages, so their requests stay. */
    ownerRenamed(tabIds, ownerSessionId) {
      for (const tabId of tabIds) {
        const request = requests.get(tabId);
        if (request) request.ownerSessionId = ownerSessionId ?? null;
      }
    },
    /** A tab's main document was replaced or crashed: nothing in it waits any more. */
    documentGone(tabId) {
      const request = requests.get(tabId);
      if (request) end(request);
    },
    /** One frame's document was replaced. */
    frameNavigated(processId, routingId) {
      const request = find({ frame: { processId, routingId } });
      if (request) end(request);
      dropGoneFrames();
    },
    /** The person clicked or typed in the page, so what it asks for next is theirs again. */
    personActed(tabId) { dismissedTabs.delete(tabId); },
    /** Call when a tab closes: its request ends with it. */
    tabClosed(tabId) {
      dismissedTabs.delete(tabId);
      const request = requests.get(tabId);
      if (request) cancel(request);
    },
    /** In-flight requests, without their QR payloads. */
    pending() { return [...requests.values()].map((request) => ({ tabId: request.tabId, relyingPartyId: request.relyingPartyId, requestType: request.requestType, state: request.state })); },
  };
}

/**
 * @typedef {{ update: (view: PhonePasskeyView) => void, close: () => void }} PhonePasskeySheet
 * @typedef {{ relyingPartyId: string, requestType: "get" | "create", origin: string, topOrigin: string | null, qrCode: string, state: string }} PhonePasskeyView
 * @typedef {{ requestId: string | null, frame: object, frameKey: string, tabId: string, ownerSessionId: string | null, relyingPartyId: string, requestType: "get" | "create", origin: string, topOrigin: string | null, qrCode: string, state: string, cancel: (() => void) | null, opening: boolean, shown: boolean, sheet: PhonePasskeySheet | null, sheetState: string | null, sheetHost: unknown }} PhonePasskeyRequest
 */
