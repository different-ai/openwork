import { z } from "zod";
import { guestWrite, type GuestPage, type GuestWrite } from "@openwork/types/extension-workspace";

const request = z.strictObject({ type: z.literal("change"), request: z.uuidv4(), change: guestWrite });
const start = z.strictObject({ type: z.literal("openwork-guest"), nonce: z.uuidv4() });

function source(code: string, nonce: string) {
  const bytes = new TextEncoder().encode(code);
  let raw = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  const policy = "default-src 'none'; base-uri 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; " +
    "object-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "'";
  return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy + '"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<style>html{color-scheme:light dark;font:16px system-ui}body{margin:0}</style></head><body><main id="guest"></main>' +
    '<script nonce="' + nonce + '" src="data:application/javascript;base64,' + btoa(raw) + '"></script></body></html>';
}

export function sameAccess(previous: GuestPage, next: GuestPage) {
  return previous.rows.length === next.rows.length &&
    JSON.stringify(previous.creatable) === JSON.stringify(next.creatable) &&
    previous.rows.every((row, i) => {
      const current = next.rows[i];
      return row.id === current.id && row.canUpdate === current.canUpdate && row.canDelete === current.canDelete &&
        JSON.stringify(row.path) === JSON.stringify(current.path);
    });
}

export function guestFrame(code: string, save: (change: GuestWrite, signal: AbortSignal) => Promise<string | null>,
  shown: (page: GuestPage) => void, fail: () => void) {
  const nonce = crypto.randomUUID();
  const srcDoc = source(code, nonce);
  let view: { type: "page"; page: GuestPage; cursor: string } | undefined;
  let active: MessagePort | undefined;
  let rendered = "";
  function update(page: GuestPage, cursor: string) {
    if (cursor === view?.cursor) return;
    view = { type: "page", page, cursor };
    active?.postMessage(view);
  }
  function attach(frame: HTMLIFrameElement | null) {
    if (!frame) return;
    const stop = new AbortController();
    const { signal } = stop;
    const used = new Set<string>();
    const timeout = window.setTimeout(invalid, 12_000);
    function close() {
      if (signal.aborted) return;
      stop.abort();
      window.clearTimeout(timeout);
      active?.close();
      active = undefined;
      rendered = "";
    }
    function invalid() {
      close();
      fail();
    }
    let navigated = false;
    let pending = false;
    frame.addEventListener("load", () => {
      if (navigated) invalid();
      navigated = true;
    }, { signal });
    window.addEventListener("message", event => {
      if (active || !frame.contentWindow || event.source !== frame.contentWindow || event.origin !== "null") return;
      const hello = start.safeParse(event.data);
      if (!hello.success || hello.data.nonce !== nonce || event.ports.length !== 1) return;
      const port = event.ports[0];
      active = port;
      port.onmessage = async message => {
        if (signal.aborted) return;
        if (message.data?.type === "rendered") {
          if (view && message.data.cursor === view.cursor) {
            window.clearTimeout(timeout);
            rendered = view.cursor;
            shown(view.page);
          }
          return;
        }
        const result = request.safeParse(message.data);
        if (!result.success || pending || used.size >= 4096 || used.has(result.data.request)) {
          invalid();
          return;
        }
        const { request: id, change } = result.data;
        used.add(id);
        if (!view || rendered !== view.cursor) {
          port.postMessage({ type: "result", request: id, error: "Check the latest version before saving." });
          return;
        }
        pending = true;
        const error = await save(change, signal).catch(() => "Check your changes before trying again.");
        pending = false;
        if (!signal.aborted) port.postMessage({ type: "result", request: id, error });
      };
      if (view) port.postMessage(view);
    }, { signal });
    return close;
  }
  return { attach, update, srcDoc };
}
