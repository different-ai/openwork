import { desktopBootstrapFromConnectClaims } from "./connect-link.mjs";

/**
 * @param {Partial<import("@openwork/types/desktop-ipc").DesktopBootstrapConfig>} config
 * @param {(iconUrl: string) => Promise<unknown>} applyBrandIconUrl
 */
export async function applyDesktopBootstrapBrandIcon(config, applyBrandIconUrl) {
  const iconUrl = typeof config.brandIconUrl === "string" ? config.brandIconUrl.trim() : "";
  if (!iconUrl) return null;
  return applyBrandIconUrl(iconUrl);
}

/**
 * @param {import("@openwork/types/connect-link").ConnectLinkClaims} claims
 * @param {{
 *   persistBootstrap: (
 *     config: Partial<import("@openwork/types/desktop-ipc").DesktopBootstrapConfig>,
 *     activation: import("@openwork/types/desktop-ipc").DesktopBootstrapConfig["enterpriseActivation"],
 *   ) => Promise<import("@openwork/types/desktop-ipc").DesktopBootstrapConfig>,
 *   applyBrandIconUrl: (iconUrl: string) => Promise<unknown>,
 *   activatedAt: string | null,
 *   requireActivation?: boolean,
 * }} dependencies
 */
export async function persistConnectLinkBranding(claims, dependencies) {
  const bootstrap = desktopBootstrapFromConnectClaims(claims);
  const activation = dependencies.activatedAt ? {
    activatedAt: dependencies.activatedAt,
    denBaseUrl: new URL(claims.den.baseUrl).origin,
    denApiBaseUrl: new URL(claims.den.apiBaseUrl || claims.den.baseUrl).origin,
  } : null;
  const config = await dependencies.persistBootstrap({
    ...bootstrap,
    ...(activation ? { apiBaseUrl: activation.denApiBaseUrl } : {}),
    ...(typeof dependencies.requireActivation === "boolean" ? { requireActivation: dependencies.requireActivation } : {}),
  }, activation);
  await applyDesktopBootstrapBrandIcon(config, dependencies.applyBrandIconUrl);
  return config;
}
