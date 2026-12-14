export const ACTIVATION_CONFIRM_UNAVAILABLE_MESSAGE = "Open OpenWork and try again.";

const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  "ac.uk", "co.il", "co.in", "co.jp", "co.kr", "co.nz", "co.uk", "co.za",
  "com.au", "com.br", "com.cn", "com.hk", "com.mx", "com.sg", "com.tr", "com.tw",
  "edu.au", "gov.au", "gov.uk", "ne.jp", "net.au", "or.jp", "org.au", "org.uk",
  "amazonaws.com", "appspot.com", "azurewebsites.net", "cloudfront.net",
  "firebaseapp.com", "fly.dev", "github.io", "gitlab.io", "herokuapp.com",
  "netlify.app", "onrender.com", "pages.dev", "run.app", "vercel.app",
  "web.app", "workers.dev",
]);

function registrableSite(value) {
  const host = new URL(value).hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host.includes(":") || /^\d+(?:\.\d+){3}$/.test(host)) return host;
  const labels = host.split(".");
  if (labels.length <= 2) return host;
  const tail2 = labels.slice(-2).join(".");
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(tail2)) {
    return labels.slice(-3).join(".");
  }
  return tail2;
}

function differentSite(origin, apiOrigin) {
  return registrableSite(origin) !== registrableSite(apiOrigin);
}

export function buildEnterpriseActivationConfirmationView({ origin, apiOrigin = null, previousOrigin = null, previousApiOrigin = null, reason = "initial" }) {
  const split = Boolean(apiOrigin && apiOrigin !== origin);
  const changingApi = reason === "api_change";
  const switchingServer = reason === "server_switch";
  const trustingApi = reason === "api_backfill" && split;
  const heading = changingApi ? "Switch Enterprise API server"
    : switchingServer ? "Switch Enterprise server"
      : trustingApi ? "Trust Enterprise API server" : "Link OpenWork Enterprise";
  const confirmLabel = changingApi || switchingServer ? "Switch server" : trustingApi ? "Trust server" : "Link";
  const rows = [];
  if (switchingServer && previousOrigin) {
    rows.push({ label: "Current", value: previousOrigin, muted: true });
  }
  rows.push({ label: "Web server", value: origin });
  if (changingApi) {
    rows.push({ label: "Previous API", value: previousApiOrigin ?? previousOrigin ?? origin, muted: true });
    rows.push({ label: "New API", value: apiOrigin ?? origin });
  } else if (split) {
    rows.push({ label: "API server", value: apiOrigin });
  }
  let consentLine = switchingServer
    ? (split
      ? "Sign-in and workspace connections will move to these servers. Continue only if your IT team manages them."
      : "Sign-in and workspace connections will move to this server. Continue only if your IT team manages it.")
    : split || changingApi
      ? "Sign-in and workspace connections use these servers. Continue only if your IT team manages them."
      : "Sign-in and workspace connections use this server. Continue only if your IT team manages it.";
  if (changingApi) consentLine += " You may need to sign in again.";
  const crossDomainWarning = apiOrigin && differentSite(origin, apiOrigin)
    ? "API server is on a different domain than the Web server." : null;
  return { heading, rows, crossDomainWarning, consentLine, confirmLabel, cancelLabel: "Cancel" };
}

export function createEnterpriseActivationConfirm({ showConfirmationDialog, getWindow, env }) {
  return async (activation) => {
    if (env.OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM === "1") return { status: "approved" };
    try {
      const window = getWindow();
      if (!window || window.isDestroyed?.()) return { status: "unavailable" };
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return await showConfirmationDialog(window, buildEnterpriseActivationConfirmationView(activation));
    } catch {
      return { status: "unavailable" };
    }
  };
}
