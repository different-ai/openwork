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

/**
 * @param {{
 *   showMessageBox: (window: import("electron").BrowserWindow, options: import("electron").MessageBoxOptions) => Promise<{ response: number }>,
 *   getWindow: () => import("electron").BrowserWindow | null,
 *   env: NodeJS.ProcessEnv,
 * }} dependencies
 */
export function createEnterpriseActivationConfirm({ showMessageBox, getWindow, env }) {
  /** @param {{ origin: string, apiOrigin?: string | null, previousOrigin?: string | null, previousApiOrigin?: string | null, reason?: "initial" | "server_switch" | "api_backfill" | "api_change" }} activation */
  return async ({ origin, apiOrigin, previousOrigin, previousApiOrigin, reason = "initial" }) => {
    if (env.OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM === "1") return { status: "approved" };
    try {
      const window = getWindow();
      if (!window || window.isDestroyed?.()) return { status: "unavailable" };
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();

      const target = apiOrigin ?? origin;
      let title = "Link OpenWork Enterprise";
      let message = `Link OpenWork Enterprise to ${origin}?`;
      let buttons = ["Link", "Cancel"];
      let detail = apiOrigin
        ? `Sign-in and workspace connections will also use ${apiOrigin}. Continue only if your IT team manages these servers.`
        : "Continue only if your IT team manages this server.";
      if (reason === "api_backfill") {
        if (apiOrigin && apiOrigin !== origin) {
          title = "Trust Enterprise API server";
          message = `Trust ${target} for ${origin}?`;
          detail = `${origin} routes sign-in and workspace connections through ${target}. Continue only if your IT team manages these servers.`;
          buttons = ["Trust server", "Cancel"];
        } else {
          detail = "Continue only if your IT team gave you this address.";
        }
      } else if (reason === "api_change") {
        title = "Confirm new Enterprise API server";
        message = `Switch ${origin} to ${target}?`;
        detail = `Sign-in and workspace connections will use ${target} instead of ${previousApiOrigin ?? previousOrigin ?? origin}. You may need to sign in again. Continue only if your IT team manages these servers.`;
        buttons = ["Switch server", "Cancel"];
      } else if (previousOrigin) {
        detail = `OpenWork Enterprise is currently linked to ${previousOrigin}.\n\n${detail}`;
      }
      if (apiOrigin && differentSite(origin, apiOrigin)) {
        detail += `\n\n${apiOrigin} is on a different domain than ${origin}.`;
      }
      const { response } = await showMessageBox(window, {
        type: "question", title, message, detail, buttons,
        defaultId: 1, cancelId: 1, noLink: true,
      });
      return { status: response === 0 ? "approved" : "declined" };
    } catch {
      return { status: "unavailable" };
    }
  };
}
