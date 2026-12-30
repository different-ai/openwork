import { useMemo } from "react";
import type { OpenworkServerClient, OpenworkSessionGroupState } from "@/app/lib/openwork-server";
import { cloudEngineFetchFor } from "@/react-app/kernel/cloud-engine";
import { useCloudEngine } from "@/react-app/kernel/cloud-engine-registration";
import { useDenAuth } from "@/react-app/kernel/den-auth-context";

export type ProjectClient = Pick<OpenworkServerClient,
  "baseUrl" | "getSessionGroups" | "createSessionGroup" | "assignSessionGroup" | "reorderSessionGroups" |
  "renameSessionGroup" | "removeSessionGroup" | "getProjectInstructions" | "saveProjectInstructions" | "listSessionGroupEvents"
> & Partial<Pick<OpenworkServerClient, "putSessionGroups">>;
export type ProjectEndpoint = { baseUrl: string; workspaceId: string; token: string; client: ProjectClient };
type Snapshot = { state: OpenworkSessionGroupState; updatedAt: number };

export function cloudProjectClient(baseUrl: string, scope: string, principal: string, send: typeof fetch): ProjectClient {
  const url = baseUrl + "/api/chat-projects";
  async function request<T>(workspaceId: string, query = "", body?: object): Promise<T> {
    if (workspaceId !== scope) throw new Error("This project belongs to another workspace.");
    const response = await send(url + query, body ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    } : {});
    const value = await response.json();
    if (cloudEngineFetchFor(baseUrl) !== send) throw new Error("The Cloud account changed.");
    return value;
  }
  // A move must reach the worker before a later move or removal.
  let pending = Promise.resolve();
  function update(workspaceId: string, body: object) {
    const result = pending.then(() => request<Snapshot>(workspaceId, "", body));
    pending = result.then(() => undefined, () => undefined);
    return result;
  }
  return {
    baseUrl: JSON.stringify([url, scope, principal]),
    getSessionGroups: id => request<Snapshot>(id),
    createSessionGroup: (ws, group) => update(ws, { action: "create", id: group.id, label: group.label }),
    assignSessionGroup: (ws, sessionId, id) => update(ws, { action: "assign", sessionId, id }),
    reorderSessionGroups: (ws, ids) => update(ws, { action: "order", ids }),
    renameSessionGroup: (ws, id, label) => update(ws, { action: "rename", id, label }),
    removeSessionGroup: (ws, id, destination = null) => update(ws, { action: "remove", id, destination }),
    getProjectInstructions: (ws, id) => request(ws, "?instructions=" + encodeURIComponent(id)),
    saveProjectInstructions: (ws, id, input) => request(ws, "", { action: "save", id, ...input }),
    listSessionGroupEvents: async (workspaceId, options) => {
      const { revision } = await request<{ revision: number }>(workspaceId, "?revision=1");
      return { items: revision > (options?.since ?? 0) ? [{
        id: String(revision), workspaceId, seq: revision, type: "session_groups.updated", action: "updated", timestamp: Date.now(),
      }] : [] };
    },
  };
}

export function useCloudProjectEndpoint(workspaceId: string | undefined) {
  const engine = useCloudEngine();
  const principal = useDenAuth().verifiedIdentity?.principalId;
  return useMemo((): ProjectEndpoint | null => {
    if (!engine || !principal || workspaceId !== engine.scope) return null;
    const send = cloudEngineFetchFor(engine.baseUrl);
    if (!send) return null;
    const client = cloudProjectClient(engine.baseUrl, workspaceId, principal, send);
    return { client, baseUrl: client.baseUrl, workspaceId, token: engine.token };
  }, [engine, principal, workspaceId]);
}
