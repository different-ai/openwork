import { useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExtensionManifest } from "@openwork/types/extensions";
import {
  workspaceEndpoint, workspaceRequest, workspaceResult, type Workspace, type WorkspaceHooks, type WorkspaceOperation, type WorkspaceResult,
  type WorkspaceSnapshot, type Fields, type Row,
} from "@openwork/types/extension-workspace";

type Permissions = NonNullable<ExtensionManifest["workspacePermissions"]>;
type Connection = {
  memberId: string;
  permissions: Permissions;
  send: (body: string, signal: AbortSignal, path: ReturnType<typeof workspaceEndpoint>) => Promise<Response>;
  current: () => boolean;
};
type Read = { cursor?: string; snapshot?: WorkspaceSnapshot; online: string[]; spaces: Workspace["spaces"] };
type Scope = {
  state: Read;
  save: (operation: WorkspaceOperation) => Promise<void>;
  models: () => Promise<readonly { id: string; name: string }[]>;
};

const messages = new Map([
  ["workspace_changed", "Someone changed this workspace. Check the latest version before trying again."],
  ["member_unavailable", "Use the email of another member assigned to this extension."],
  ["external_email_required", "Guest links need an external email. Use Share with member for a teammate."],
  ["workspace_full", "This workspace has reached its storage or sharing limit."],
  ["reauth_required", "Sign in again before creating an external link."],
  ["empty_collection", "Save a record before sharing this collection."],
  ["agent_busy", "Wait for the current turn to finish."],
  ["agent_unavailable", "The agent couldn’t finish. Check the conversation before trying again."],
  ["model_unavailable", "Choose a model your account can use."],
  ["context_too_large", "There’s too much data for one turn. Start a smaller workspace."],
]);

class AccessEnded extends Error {
  constructor() { super("You no longer have access to this workspace."); }
}

function room(workspace: Workspace) {
  if (!workspace.current) throw new AccessEnded();
  return { workspaceId: workspace.current.id, revision: workspace.current.revision };
}

export function workspaceHooks(connection: Connection): WorkspaceHooks {
  const { memberId, permissions, current } = connection;
  const session = crypto.randomUUID();
  const scopes = new WeakMap<Workspace, Scope>();
  const empty: Read = { online: [], spaces: [] };
  function resolve(workspace: Workspace) {
    const scope = scopes.get(workspace);
    if (!scope) throw new AccessEnded();
    return scope;
  }

  async function request(operation: WorkspaceOperation, signal: AbortSignal): Promise<WorkspaceResult> {
    if (!current()) throw new AccessEnded();
    const input = workspaceRequest.safeParse({ memberId, operation });
    if (!input.success) throw new Error("Check the values and lengths, then try again.");
    const response = await connection.send(JSON.stringify(input.data), signal, workspaceEndpoint(input.data.operation));
    const payload: unknown = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!current()) throw new AccessEnded();
    if (response.ok) return workspaceResult.parse(payload);
    const code = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string" ? payload.error : "";
    const message = messages.get(code);
    if (message) throw new Error(message);
    if ([401, 403, 404, 410].includes(response.status)) throw new AccessEnded();
    throw new Error("Couldn’t confirm the result. Check for changes before trying again.");
  }

  function useWorkspace(id?: string | null): Workspace {
    const client = useQueryClient();
    const key = ["extension-workspace", session, id ?? null];
    const force = useRef(false);
    const query = useQuery<Read>({
      queryKey: key, retry: false, gcTime: 0, staleTime: 8000, refetchOnWindowFocus: "always",
      refetchInterval: query => query.state.error instanceof AccessEnded ? false : query.state.error ? 3000 : id ? 250 : 5000,
      refetchIntervalInBackground: true,
      queryFn: async ({ signal }) => {
        const previous = force.current ? undefined : client.getQueryData<Read>(key);
        force.current = false;
        const read = await request(id ? {
          op: "sync", workspaceId: id, present: !document.hidden, cursor: previous?.cursor,
        } : { op: "list" }, signal);
        if (!id && read.kind === "index") return { ...empty, spaces: read.spaces };
        if (read.kind === "sync") {
          const snapshot = read.snapshot ?? previous?.snapshot;
          if (snapshot && snapshot.id === id && snapshot.revision === read.revision) return { cursor: read.cursor, snapshot, online: read.online, spaces: [] };
        }
        throw new AccessEnded();
      },
    });
    const ready = current() && query.isSuccess && !query.isPaused && !query.isStale;
    function checkAccess() {
      const live = client.getQueryState<Read>(key);
      if (!ready || !current() || !live?.data || live.status !== "success" || live.fetchStatus === "paused" ||
        Date.now() - live.dataUpdatedAt > 8000) throw new AccessEnded();
    }
    const state = ready ? query.data ?? empty : empty;
    const snapshot = state.snapshot;
    const role = snapshot?.role;
    const admin = role === "admin";
    const refresh = async () => { force.current = true; await query.refetch(); };
    async function command(operation: WorkspaceOperation) {
      checkAccess();
      try {
        return await request(operation, AbortSignal.timeout(42_000));
      } finally {
        if (current() && client.getQueryState(key)) await refresh();
      }
    }
    async function save(operation: WorkspaceOperation) {
      const result = await command(operation);
      if (result.kind !== "saved") throw new Error("Check the workspace before trying again.");
    }
    const workspace: Workspace = {
      status: ready ? "ready" : !current() || query.error instanceof AccessEnded ? "revoked" : query.isLoading ? "loading" : "offline",
      memberId, current: snapshot ? { id: snapshot.id, name: snapshot.name, role: snapshot.role, revision: snapshot.revision } : null,
      members: snapshot?.members ?? [], spaces: state.spaces, guests: snapshot?.guests ?? [],
      canCreate: ready && permissions.includes("workspace.write"),
      canEdit: (admin || role === "editor") && permissions.includes("workspace.write"),
      canShare: admin && permissions.includes("workspace.share"),
      canInvite: admin && snapshot?.externalSharing === true,
      canAsk: !!role && role !== "viewer" && permissions.includes("workspace.agent"),
      refresh,
      async create(name) {
        const workspaceId = crypto.randomUUID();
        await save({ op: "create", workspaceId, name });
        return workspaceId;
      },
      share: (email, role) => save({ op: "share", ...room(workspace), email, role }),
      revoke: memberId => save({ op: "revoke", ...room(workspace), memberId }),
      invite: (email, collection) => save({ op: "invite", ...room(workspace), email, collection }),
      withdraw: id => save({ op: "withdraw", ...room(workspace), id }),
      delete: () => save({ op: "delete", ...room(workspace) }),
    };
    scopes.set(workspace, {
      state, save,
      async models() {
        checkAccess();
        const result = await request({ op: "models", workspaceId: room(workspace).workspaceId }, AbortSignal.timeout(15_000));
        if (result.kind !== "models") throw new AccessEnded();
        return result.models;
      },
    });
    return workspace;
  }

  function useCollection<T extends Fields>(space: Workspace, collection: string, accepts: (data: Fields) => data is T) {
    const { state, save } = resolve(space);
    const rows: Row<T>[] = [];
    let rejected = 0;
    for (const item of state.snapshot?.rows ?? []) {
      if (item.collection !== collection) continue;
      if (!accepts(item.data)) { rejected++; continue; }
      rows.push({ ...item, data: item.data });
    }
    function put(data: T, row?: Row<T>) {
      if (!accepts(data)) throw new Error("Check this record before saving.");
      return save({ op: "put", workspaceId: room(space).workspaceId, collection, data,
        id: row?.id ?? crypto.randomUUID(), expected: row?.revision ?? 0 });
    }
    return {
      rows, rejected, create: (data: T) => put(data), update: (row: Row<T>, data: T) => put(data, row),
      remove: (row: Row<T>) => save({ op: "remove", workspaceId: room(space).workspaceId, collection, id: row.id, expected: row.revision }),
    };
  }

  return {
    useWorkspace, useCollection,
    usePresence(space) {
      const { online } = resolve(space).state;
      return space.members.filter(person => online.includes(person.memberId));
    },
    useAgent(space) {
      const { state: { snapshot }, save, models } = resolve(space);
      return {
        turns: snapshot?.turns ?? [], pending: snapshot?.pending ?? null, models,
        send: (message, { model, collect }) => save({ op: "send", ...room(space), message, model, collect }),
        async stop() {
          if (!snapshot?.pending) throw new Error("There’s no active turn.");
          await save({ op: "stop", workspaceId: room(space).workspaceId, turnId: snapshot.pending.id });
        },
      };
    },
  };
}
