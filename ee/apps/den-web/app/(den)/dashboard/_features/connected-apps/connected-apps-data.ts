import { z } from "zod";
import { fallbackMcpClientName } from "../../../../mcp/use-mcp-client";
import { requestJson } from "../../../_lib/den-flow";

const connectedApp = z.object({
  id: z.string(), clientId: z.string(), name: z.string().nullable(),
  organizationId: z.string().nullable(), organizationName: z.string().nullable(),
  scopes: z.array(z.string()), connectedAt: z.iso.datetime({ offset: true }),
});
const connectedAppsResponse = z.object({ items: z.array(connectedApp), nextCursor: z.string().nullable() });
export type ConnectedApp = z.infer<typeof connectedApp>;

const cloudDeployment = z.object({ version: z.literal(1), deployment: z.literal("cloud") });

export async function loadConnectedAppsAvailability(): Promise<boolean> {
  const result = await requestJson("/v1/features", { method: "GET" }, 4000).catch(() => null);
  return result?.response.ok === true && cloudDeployment.safeParse(result.payload).success;
}

export function connectedAppName(app: Pick<ConnectedApp, "name" | "clientId">) {
  return app.name?.trim() || fallbackMcpClientName(app.clientId) || "Unnamed app";
}

export async function loadConnectedApps(signal: AbortSignal): Promise<ConnectedApp[]> {
  const apps: ConnectedApp[] = [];
  const seen = new Set<string>();
  const params = new URLSearchParams({ limit: "100" });
  while (true) {
    signal.throwIfAborted();
    const { response, payload } = await requestJson(`/v1/me/connected-apps?${params}`, { method: "GET", cache: "no-store", signal });
    signal.throwIfAborted();
    const result = connectedAppsResponse.safeParse(payload);
    if (!response.ok || !result.success) throw new Error("Couldn’t load your connected apps.");
    const { items, nextCursor } = result.data;
    apps.push(...items);
    if (nextCursor === null) return apps;
    if (seen.has(nextCursor)) throw new Error("Couldn’t load your connected apps.");
    seen.add(nextCursor);
    params.set("cursor", nextCursor);
  }
}

export async function disconnectApp(id: string) {
  const result = await requestJson(`/v1/me/connected-apps/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
  if (result?.response.status !== 204) throw new Error("Couldn’t disconnect this app. Try again.");
}
