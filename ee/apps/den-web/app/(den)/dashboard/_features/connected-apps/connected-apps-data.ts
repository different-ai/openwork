import { z } from "zod";
import { fallbackMcpClientName } from "../../../../mcp/use-mcp-client";
import { requestJson } from "../../../_lib/den-flow";

const connectedApp = z.object({
  id: z.string(), clientId: z.string(), name: z.string().nullable(),
  organizationId: z.string().nullable(), organizationName: z.string().nullable(),
  scopes: z.array(z.string()), connectedAt: z.iso.datetime({ offset: true }),
});
const connectedAppsResponse = z.object({ items: z.array(connectedApp) });
export type ConnectedApp = z.infer<typeof connectedApp>;

export function connectedAppName(app: Pick<ConnectedApp, "name" | "clientId">) {
  return app.name?.trim() || fallbackMcpClientName(app.clientId) || "Unnamed app";
}

export async function loadConnectedApps(signal: AbortSignal): Promise<ConnectedApp[]> {
  const { response, payload } = await requestJson("/v1/me/connected-apps", { method: "GET", cache: "no-store", signal });
  const result = connectedAppsResponse.safeParse(payload);
  if (!response.ok || !result.success) throw new Error("Couldn’t load your connected apps.");
  return result.data.items;
}

export async function disconnectApp(id: string) {
  const result = await requestJson(`/v1/me/connected-apps/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
  if (result?.response.status !== 204) throw new Error("Couldn’t disconnect this app. Try again.");
}
