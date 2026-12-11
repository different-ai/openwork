import type { readGatewayUsageScope } from "@/app/lib/gateway-usage-scope";
import { readManagedGatewayUrl, replaceManagedGatewayRoutes } from "@/react-app/infra/managed-gateway-routes";

type ManagedGateway = { id: string; source: string; credentialStatus: string; gatewayBaseUrl?: string };

export function rememberManagedGatewayProviders(scope: ReturnType<typeof readGatewayUsageScope>, providers: readonly ManagedGateway[]) {
  const routes = new Map<string, URL>();
  for (const provider of providers) {
    if (provider.source !== "openwork_gateway" || provider.credentialStatus !== "ready" || !provider.gatewayBaseUrl) continue;
    const route = readManagedGatewayUrl(provider.gatewayBaseUrl);
    if (!route || route.search || route.hash) continue;
    route.pathname = route.pathname.replace(/\/+$/, "");
    if (route.pathname.endsWith(`/api/v1/providers/${provider.id}`)) routes.set(provider.id, route);
  }
  replaceManagedGatewayRoutes(scope, routes);
}
