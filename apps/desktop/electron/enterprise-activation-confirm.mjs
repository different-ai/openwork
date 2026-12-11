export function isDeterministicApiOrigin(api, web) {
  return api.hostname === `api.${web.hostname}` && api.protocol === web.protocol && api.port === web.port;
}

/** @param {{ origin: string, apiOrigin: string | null, previousOrigin: string | null }} origins */
export function connectLinkActivationPrompt({ origin, apiOrigin, previousOrigin }) {
  const requireInteractive = apiOrigin !== null && !isDeterministicApiOrigin(new URL(apiOrigin), new URL(origin));
  return { origin, apiOrigin, previousOrigin, requireInteractive };
}

/**
 * @param {{
 *   showMessageBox: (window: import("electron").BrowserWindow, options: import("electron").MessageBoxOptions) => Promise<{ response: number }>,
 *   getWindow: () => import("electron").BrowserWindow | null,
 *   env: NodeJS.ProcessEnv,
 * }} dependencies
 */
export function createEnterpriseActivationConfirm({ showMessageBox, getWindow, env }) {
  /** @param {{ origin: string, apiOrigin?: string | null, previousOrigin?: string | null, requireInteractive?: boolean }} activation */
  return async ({ origin, apiOrigin, previousOrigin, requireInteractive }) => {
    if (!requireInteractive && env.OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM === "1") return true;
    const window = getWindow();
    if (!window) return false;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();

    const warning = apiOrigin
      ? `OpenWork will also trust this API server: ${apiOrigin}.\n\nContinue only if your IT team gave you both addresses.`
      : "Continue only if your IT team gave you this address.";
    const { response } = await showMessageBox(window, {
      type: "question",
      title: "Link OpenWork Enterprise",
      message: `Link OpenWork Enterprise to ${origin}?`,
      detail: previousOrigin ? `OpenWork Enterprise is currently linked to ${previousOrigin}.\n\n${warning}` : warning,
      buttons: ["Link", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return response === 0;
  };
}
