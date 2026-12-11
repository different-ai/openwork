import { readGatewayUsageScope } from "./gateway-usage-scope";

type ManagedGateway = { id: string; source: string; credentialStatus: string; gatewayBaseUrl?: string };
let inventory: { scope: ReturnType<typeof readGatewayUsageScope>; routes: ReadonlyMap<string, URL> } | undefined;

function httpUrl(value: string) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function rememberManagedGatewayProviders(scope: ReturnType<typeof readGatewayUsageScope>, providers: readonly ManagedGateway[]) {
  if (scope !== readGatewayUsageScope()) return;
  const routes = new Map<string, URL>();
  for (const provider of providers) {
    if (provider.source !== "openwork_gateway" || provider.credentialStatus !== "ready" || !provider.gatewayBaseUrl) continue;
    const route = httpUrl(provider.gatewayBaseUrl);
    if (!route || route.search || route.hash) continue;
    route.pathname = route.pathname.replace(/\/+$/, "");
    if (route.pathname.endsWith(`/api/v1/providers/${provider.id}`)) routes.set(provider.id, route);
  }
  inventory = { scope, routes };
}

export function isManagedGatewayTransport(providerId: string, requestUrls: readonly string[]): boolean {
  const scope = readGatewayUsageScope();
  if (!scope.token || !scope.organizationId || inventory?.scope !== scope) return false;
  const route = inventory.routes.get(providerId);
  if (!route) return false;
  return requestUrls.every((value) => {
    const url = httpUrl(value);
    return url?.origin === route.origin && url.pathname.startsWith(`${route.pathname}/`);
  });
}
