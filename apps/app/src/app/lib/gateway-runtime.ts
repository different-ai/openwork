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
