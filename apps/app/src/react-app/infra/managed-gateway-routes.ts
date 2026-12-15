import { readGatewayUsageScope } from "@/app/lib/gateway-usage-scope";

export { readManagedGatewayUrl, readVerifiedGatewayBridge, rememberVerifiedGatewayBridge } from "@/app/lib/opencode-v2-adapter";

let inventory: { scope: ReturnType<typeof readGatewayUsageScope>; routes: ReadonlyMap<string, URL> } | undefined;

export function replaceManagedGatewayRoutes(scope: ReturnType<typeof readGatewayUsageScope>, routes: ReadonlyMap<string, URL>) {
  if (scope === readGatewayUsageScope()) inventory = { scope, routes };
}

export function readManagedGatewayRoute(providerId: string): URL | undefined {
  const scope = readGatewayUsageScope();
  return scope.token && scope.organizationId && inventory?.scope === scope ? inventory.routes.get(providerId) : undefined;
}
