import { inferenceErrorTransport } from "@openwork/types/den/inference";
import { readManagedGatewayRoute, readManagedGatewayUrl } from "@/react-app/infra/managed-gateway-routes";

export function isManagedGatewayTransport(providerId: string, error: unknown): boolean {
  const route = readManagedGatewayRoute(providerId);
  const { urls, origins } = inferenceErrorTransport(error);
  if (!route || (!urls.length && !origins.length)) return false;
  return urls.every((value) => {
    const url = readManagedGatewayUrl(value);
    return url?.origin === route.origin && url.pathname.startsWith(`${route.pathname}/`);
  }) && origins.every((value) => {
    const url = readManagedGatewayUrl(value);
    return url?.origin === route.origin && url.pathname === "/" && !url.search && !url.hash;
  });
}
