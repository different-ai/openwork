// The sheet that shows Chromium's hybrid (phone passkey) QR code over the
// window. It is a separate, sandboxed, script-free window: the page that asked
// for the passkey cannot reach it, and it has no preload or Node access.
// Cancel is a link the main process intercepts; Esc cancels too.
//
// The page is served from memory at an address that says nothing about the
// request. Window addresses are recorded in error reports, so the code must
// never be part of one.
import { renderSVG } from "uqr";
import { nativeLanguage, nativeText } from "./native-language.mjs";

const SCHEME = "openwork-passkey";
const CANCEL_URL = `${SCHEME}:cancel`;

// Mirrors apps/app/src/app/index.css tokens (Radix slate, --radius,
// --dls-radius). This window cannot load the app stylesheet.
const SHEET_CSS = `
:root { color-scheme: light dark; --background: #fcfcfd; --foreground: #1c2024; --muted-foreground: #60646c; --border: #e0e1e6; --radius: 0.45rem; --dls-radius: 16px; }
@media (prefers-color-scheme: dark) { :root { --background: #111113; --foreground: #edeef0; --muted-foreground: #b0b4ba; --border: #2e3135; } }
* { box-sizing: border-box; margin: 0; }
html, body { height: 100%; }
body { font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; background: var(--background); color: var(--foreground); display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 20px 16px 16px; user-select: none; overflow: hidden; }
header { align-self: stretch; flex: 0 1 auto; min-height: 0; overflow-y: auto; text-align: center; overflow-wrap: anywhere; }
h1 { font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
.origin { color: var(--muted-foreground); font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; margin-top: 4px; }
.code { flex: none; width: 232px; height: 232px; border-radius: var(--dls-radius); background: #fcfcfd; padding: 4px; overflow: hidden; box-shadow: 0 0 0 1px var(--border); }
.code svg { width: 100%; height: 100%; display: block; }
.code.dim { opacity: 0.25; }
.state { flex: none; min-height: 20px; text-align: center; font-weight: 500; }
.state small { display: block; font-weight: 400; color: var(--muted-foreground); font-size: 12px; }
.actions { flex: none; margin-top: auto; display: flex; justify-content: flex-end; align-self: stretch; }
a.button { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 12px; border-radius: var(--radius); color: var(--foreground); text-decoration: none; box-shadow: inset 0 0 0 1px var(--border); font-weight: 500; }
a.button:focus-visible { outline: 2px solid var(--foreground); outline-offset: 2px; }
kbd { font: 11px ui-monospace, Menlo, monospace; color: var(--muted-foreground); }
`;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

// The end of a host name says whose site it is, so a long one loses its start.
const MAX_HOST = 60;
function shortHost(host) {
  return host.length > MAX_HOST ? `…${host.slice(-MAX_HOST)}` : host;
}
function shortOrigin(origin) {
  const [scheme, host] = origin.split("://");
  return `${scheme}://${shortHost(host)}`;
}

/** What the sheet says for each state: one state line, with a fix when one exists. */
export function phonePasskeyStateLine(state) {
  switch (state) {
    case "phone-connected": return { text: nativeText("Phone connected"), hint: nativeText("Keep your phone near this computer") };
    case "advert-received":
    case "ready": return { text: nativeText("Continue on your phone"), hint: null };
    case "bluetooth-off": return { text: nativeText("Bluetooth is off"), hint: nativeText("Turn on Bluetooth on this computer to use your phone") };
    case "bluetooth-permission-denied": return { text: nativeText("OpenWork can't use Bluetooth"), hint: nativeText("Allow it in System Settings, Privacy & Security, Bluetooth") };
    default: return { text: nativeText("Scan with your phone's camera"), hint: null };
  }
}

/**
 * @param {import("./browser-phone-passkeys.mjs").PhonePasskeyView} view
 * @param {{ focusCancel?: boolean }} [options] Redraws put focus back on Cancel.
 */
export function renderPhonePasskeySheetHtml(view, { focusCancel = false } = {}) {
  const saving = view.requestType === "create";
  const title = saving
    ? nativeText("Save a passkey for {site} on your phone", { site: shortHost(view.relyingPartyId) })
    : nativeText("Sign in to {site} with your phone", { site: shortHost(view.relyingPartyId) });
  // Say who asked whenever it is not exactly the site named in the title, and
  // which page it is inside when another site embeds it.
  const origins = [
    view.origin !== `https://${view.relyingPartyId}` ? nativeText("Requested by {site}", { site: shortOrigin(view.origin) }) : null,
    view.topOrigin ? nativeText("Inside a page from {site}", { site: shortOrigin(view.topOrigin) }) : null,
  ].filter((line) => line !== null);
  const codeLabel = saving
    ? nativeText("QR code for saving a passkey on your phone")
    : nativeText("QR code for signing in with your phone");
  const cancel = escapeHtml(nativeText("Cancel"));
  const line = phonePasskeyStateLine(view.state);
  const dim = ["advert-received", "ready", "bluetooth-off", "bluetooth-permission-denied"].includes(view.state);
  const qr = renderSVG(view.qrCode, { ecc: "L", border: 4, pixelSize: 4, whiteColor: "#fcfcfd", blackColor: "#1c2024" });
  return `<!doctype html><html lang="${nativeLanguage()}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${escapeHtml(nativeText("Use your phone"))}</title><style>${SHEET_CSS}</style></head>
<body>
<header><h1>${escapeHtml(title)}</h1>${origins.map((origin) => `<p class="origin">${escapeHtml(origin)}</p>`).join("")}</header>
<div class="code${dim ? " dim" : ""}" role="img" aria-label="${escapeHtml(codeLabel)}">${qr}</div>
<p class="state" role="status">${escapeHtml(line.text)}${line.hint ? `<small>${escapeHtml(line.hint)}</small>` : ""}</p>
<div class="actions"><a class="button" role="button" aria-label="${cancel}" aria-keyshortcuts="Escape" href="${CANCEL_URL}"${focusCancel ? " autofocus" : ""}>${cancel} <kbd>esc</kbd></a></div>
</body></html>`;
}

// Address of each open sheet to its page. Entries last as long as the window.
const pages = new Map();
let nextSheet = 0;

function servePages(protocol) {
  if (protocol.isProtocolHandled(SCHEME)) return;
  protocol.handle(SCHEME, (request) => {
    const page = pages.get(request.url);
    return page === undefined
      ? new Response(null, { status: 404 })
      : new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  });
}

/**
 * Opens the sheet over `parent`. Returns the controller the request uses.
 * @param {typeof import("electron").BrowserWindow} BrowserWindow
 * @param {import("electron").BrowserWindow} parent
 * @param {import("./browser-phone-passkeys.mjs").PhonePasskeyView} view
 * @param {{ cancel: () => void, failed: () => void }} actions
 * @returns {import("./browser-phone-passkeys.mjs").PhonePasskeySheet}
 */
export function openPhonePasskeySheet(BrowserWindow, parent, view, actions) {
  let closedByOwner = false;
  let load = 0;
  const sheet = new BrowserWindow({
    parent,
    modal: true,
    show: false,
    width: 360,
    height: 456,
    useContentSize: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    title: nativeText("Use your phone"),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      webSecurity: true,
      spellcheck: false,
      devTools: false,
      // In-memory partition: nothing from the browser's profile, nothing kept.
      partition: "openwork-phone-passkey-sheet",
    },
  });
  sheet.removeMenu?.();
  const contents = sheet.webContents;
  const address = `${SCHEME}:sheet-${++nextSheet}`;

  function close() {
    closedByOwner = true;
    pages.delete(address);
    parent.removeListener("closed", fail);
    if (!sheet.isDestroyed()) sheet.close();
  }
  function fail() {
    if (closedByOwner) return;
    close();
    actions.failed();
  }
  function draw(html) {
    const current = ++load;
    pages.set(address, html);
    // A newer draw or a close aborts this load; only the latest one can fail the sheet.
    sheet.loadURL(address).catch(() => { if (current === load) fail(); });
  }

  servePages(contents.session.protocol);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (url === CANCEL_URL) actions.cancel();
  });
  contents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.key === "Escape") {
      event.preventDefault();
      actions.cancel();
    }
  });
  contents.on("render-process-gone", fail);
  parent.once("closed", fail);
  sheet.on("closed", () => {
    pages.delete(address);
    if (closedByOwner) return;
    closedByOwner = true;
    parent.removeListener("closed", fail);
    actions.cancel();
  });
  sheet.once("ready-to-show", () => { if (!closedByOwner && !sheet.isDestroyed() && !parent.isDestroyed()) sheet.show(); });
  draw(renderPhonePasskeySheetHtml(view));
  return {
    update(next) { if (!closedByOwner && !sheet.isDestroyed()) draw(renderPhonePasskeySheetHtml(next, { focusCancel: true })); },
    close,
  };
}
