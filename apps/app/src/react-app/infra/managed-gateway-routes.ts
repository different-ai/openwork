import { readGatewayUsageScope } from "@/app/lib/gateway-usage-scope";

let inventory: { scope: ReturnType<typeof readGatewayUsageScope>; routes: ReadonlyMap<string, URL> } | undefined;

export function readManagedGatewayUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function replaceManagedGatewayRoutes(scope: ReturnType<typeof readGatewayUsageScope>, routes: ReadonlyMap<string, URL>) {
  if (scope === readGatewayUsageScope()) inventory = { scope, routes };
}

type VerifiedBridgeRoute = { scope: ReturnType<typeof readGatewayUsageScope>; route: URL; requestUrl: string };
const bridgeRoutes = new WeakMap<object, VerifiedBridgeRoute>();

export function rememberVerifiedGatewayBridge(error: object, binding: VerifiedBridgeRoute) {
  if (binding.scope === readGatewayUsageScope()) bridgeRoutes.set(error, binding);
}

export function readVerifiedGatewayBridge(error: unknown): VerifiedBridgeRoute | undefined {
  const binding = error && typeof error === "object" ? bridgeRoutes.get(error) : undefined;
  return binding?.scope === readGatewayUsageScope() ? binding : undefined;
}

export function readManagedGatewayRoute(providerId: string): URL | undefined {
  const scope = readGatewayUsageScope();
  return scope.token && scope.organizationId && inventory?.scope === scope ? inventory.routes.get(providerId) : undefined;
}
