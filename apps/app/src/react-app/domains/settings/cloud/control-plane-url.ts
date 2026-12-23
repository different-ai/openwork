import {
  DEFAULT_DEN_BASE_URL,
  HOSTED_DEFAULT_DEN_BASE_URL,
  normalizeDenBaseUrl,
  readDenBootstrapConfig,
  resolveDenBaseUrls,
  setDenBootstrapConfig,
  writeDenSettings,
} from "@/app/lib/den";
import { normalizeOrganizationServerInput } from "@/app/lib/organization-server-input";

function normalizeControlPlaneInput(value: string) {
  const serverOrigin = normalizeOrganizationServerInput(value);
  return serverOrigin ? normalizeDenBaseUrl(serverOrigin) : null;
}

export function isValidControlPlaneUrl(value: string) {
  return normalizeControlPlaneInput(value) !== null;
}

export function isDefaultControlPlaneUrl(value: string, defaultBaseUrl = DEFAULT_DEN_BASE_URL) {
  const normalized = normalizeDenBaseUrl(value);
  if (!normalized) return value.trim().length === 0;
  return resolveDenBaseUrls(normalized).baseUrl === resolveDenBaseUrls(defaultBaseUrl).baseUrl;
}

export function displayCustomControlPlaneUrl(value: string) {
  const normalized = normalizeDenBaseUrl(value);
  if (!normalized) return value;
  const standardHostedDefault = isDefaultControlPlaneUrl(DEFAULT_DEN_BASE_URL, HOSTED_DEFAULT_DEN_BASE_URL);
  return standardHostedDefault && isDefaultControlPlaneUrl(normalized, HOSTED_DEFAULT_DEN_BASE_URL)
    ? ""
    : resolveDenBaseUrls(normalized).baseUrl;
}

export { formatControlPlaneHost } from "@/react-app/infra/control-plane-display";

export async function saveControlPlaneUrl(value: string) {
  const normalized = normalizeControlPlaneInput(value);
  if (!normalized) return null;

  const bootstrap = readDenBootstrapConfig();
  const persisted = await setDenBootstrapConfig({
    baseUrl: normalized,
    requireSignin: bootstrap.requireSignin,
    requireActivation: bootstrap.requireActivation,
  });

  writeDenSettings(
    {
      baseUrl: persisted.baseUrl,
      authToken: null,
      activeOrgId: null,
      activeOrgSlug: null,
      activeOrgName: null,
    },
    { persistBootstrap: false, intentionalActiveOrgClear: true },
  );

  return persisted;
}

export function defaultControlPlaneUrl() {
  return resolveDenBaseUrls(DEFAULT_DEN_BASE_URL).baseUrl;
}
