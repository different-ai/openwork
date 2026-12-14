import { getDomain } from "tldts";

export const ACTIVATION_CONFIRM_UNAVAILABLE_MESSAGE = "Open OpenWork and try again.";

function differentSite(origin, apiOrigin) {
  const site = (value) => {
    const host = new URL(value).hostname;
    return getDomain(host, { allowPrivateDomains: true }) ?? host;
  };
  return site(origin) !== site(apiOrigin);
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
