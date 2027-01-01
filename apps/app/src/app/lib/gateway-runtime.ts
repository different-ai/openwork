export type OpenworkGatewayMarker = {
  version?: number;
  build?: string;
  denBaseUrl?: string;
};

declare global {
  interface Window {
    __OPENWORK_GATEWAY__?: OpenworkGatewayMarker;
  }
}

const DEN_AUTH_TOKEN_STORAGE_KEY = "openwork.den.authToken";
export const WEB_HANDOFF_PREFIX = "openwork.web-setup.v1:";
export const WEB_HANDOFFS_CLEARED = "openwork:web-handoffs-cleared";
export const SESSION_DRAFT_STORAGE_KEY = "openwork.session-drafts.v2";

const pageReads = new WeakMap<Document, AbortController>();

export function webReadSignal(signal?: AbortSignal | null) {
  const page = window.document;
  let reads = pageReads.get(page);
  if (!reads) {
    reads = new AbortController();
    pageReads.set(page, reads);
    let resume: ReturnType<typeof setTimeout> | undefined;
    const renew = () => {
      clearTimeout(resume);
      if (pageReads.get(page)?.signal.aborted) pageReads.set(page, new AbortController());
    };
    window.addEventListener("beforeunload", () => {
      pageReads.get(page)?.abort();
      clearTimeout(resume);
      resume = setTimeout(renew, 1_500);
    });
    window.addEventListener("pagehide", () => {
      clearTimeout(resume);
      pageReads.get(page)?.abort();
    });
    window.addEventListener("pageshow", renew);
  }
  reads.signal.throwIfAborted();
  if (!signal) return reads.signal;
  return typeof AbortSignal.any === "function" ? AbortSignal.any([reads.signal, signal]) : signal;
}

export function clearWebHandoffs() {
  if (!isOpenworkGatewayRuntime()) return;
  try {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith(WEB_HANDOFF_PREFIX) || key === SESSION_DRAFT_STORAGE_KEY) window.sessionStorage.removeItem(key);
    }
  } catch {}
  window.dispatchEvent(new Event(WEB_HANDOFFS_CLEARED));
}

export function isOpenworkGatewayRuntime() {
  return typeof window !== "undefined" && window.__OPENWORK_GATEWAY__?.version === 1;
}

export function isHostedPhone() {
  if (!isOpenworkGatewayRuntime()) return false;
  const agent = window.navigator.userAgent;
  return /\b(iPhone|iPod|Windows Phone)\b/i.test(agent) || (/\bAndroid\b/i.test(agent) && /\bMobile\b/i.test(agent));
}

export function getOpenworkGatewayOrigin() {
  if (!isOpenworkGatewayRuntime()) return null;
  const origin = window.location.origin.trim();
  return origin || null;
}

export function readOpenworkGatewayDenBaseUrl() {
  if (!isOpenworkGatewayRuntime()) return null;
  const value = window.__OPENWORK_GATEWAY__?.denBaseUrl;
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function readOpenworkGatewayDenToken() {
  if (!isOpenworkGatewayRuntime()) return "";
  try {
    return window.localStorage.getItem(DEN_AUTH_TOKEN_STORAGE_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}
