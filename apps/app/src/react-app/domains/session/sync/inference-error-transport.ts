import { inferenceErrorTransport } from "@openwork/types/den/inference";
import { readManagedGatewayRoute, readManagedGatewayUrl, readVerifiedGatewayBridge } from "@/react-app/infra/managed-gateway-routes";

export function isManagedGatewayTransport(providerId: string, error: unknown): boolean {
  const direct = readManagedGatewayRoute(providerId);
  if (!direct) return false;
  const { urls, origins } = inferenceErrorTransport(error);
  const bridge = readVerifiedGatewayBridge(error);
  const route = bridge?.route ?? direct;
  if (bridge && route.pathname !== `/api/v1/providers/${providerId}`) return false;
  const evidence = bridge ? [...urls, bridge.requestUrl] : urls;
  if (!evidence.length && !origins.length) return false;
  return evidence.every((value) => {
    const url = readManagedGatewayUrl(value);
    return url?.origin === route.origin && url.pathname.startsWith(`${route.pathname}/`)
      && (!bridge || url.pathname === new URL(bridge.requestUrl).pathname);
  }) && origins.every((value) => {
    const url = readManagedGatewayUrl(value);
    return url?.origin === route.origin && url.pathname === "/" && !url.search && !url.hash;
  });
}
