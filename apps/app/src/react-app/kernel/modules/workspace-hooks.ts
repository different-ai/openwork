import { useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExtensionManifest } from "@openwork/types/extensions";
import { registerItemSource } from "./extension-items";
import {
  pathOf, permits, roleRules, samePath, resourceRules, type Path, type Action,
  selectedRecords, workspaceInput, workspaceInputLimit, workspaceSelection,
  workspaceEndpoint, workspaceRequest, workspaceResult, type Workspace, type WorkspaceHooks, type WorkspaceOperation, type WorkspaceResult,
  type WorkspaceSnapshot, type Fields, type Row,
} from "@openwork/types/extension-workspace";

type Permissions = NonNullable<ExtensionManifest["workspacePermissions"]>;
type Connection = {
  memberId: string;
  permissions: Permissions;
  send: (body: string, signal: AbortSignal, path: ReturnType<typeof workspaceEndpoint>) => Promise<Response>;
  current: () => boolean;
  source?: { id: string; name: string; signal: AbortSignal };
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
  ["external_email_required", "Guest links need an external email. Share with a teammate through member access."],
  ["workspace_full", "This workspace has reached its storage or sharing limit."],
  ["reauth_required", "Sign in again before creating an external link."],
  ["empty_collection", "Save a record before sharing this collection."],
  ["agent_busy", "Wait for the current turn to finish."],
  ["agent_unavailable", "The agent couldn’t finish. Check the conversation before trying again."],
  ["model_unavailable", "Choose a model your account can use."],
  ["context_too_large", "There’s too much data for one question. Try asking about fewer records."],
  ["question_source_unavailable", "A selected record changed or isn’t available to the assistant. Check the selection and try again."],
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

  if (connection.source) registerItemSource({ id: connection.source.id, name: connection.source.name, current, request }, connection.source.signal);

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
    function liveRead() {
      const live = client.getQueryState<Read>(key);
      if (!ready || !current() || !live?.data || live.status !== "success" || live.fetchStatus === "paused" ||
        Date.now() - live.dataUpdatedAt > 8000) return;
      return live.data;
    }
    function checkAccess() {
      const live = liveRead();
      if (!live) throw new AccessEnded();
      return live.snapshot;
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
    const policy = snapshot?.resources ?? (role ? roleRules(role) : []);
    const can = (path: Path, action: Action) => {
      if (!snapshot || !permits(policy, path, action)) return false;
      if (path[0] === "agent" || path[0] === "conversation") return permissions.includes("workspace.agent");
      return action === "read" || permissions.includes("workspace.write");
    };
    const workspace: Workspace = {
      status: ready ? "ready" : !current() || query.error instanceof AccessEnded ? "revoked" : query.isLoading ? "loading" : "offline",
      memberId, current: snapshot ? { id: snapshot.id, name: snapshot.name, role: snapshot.role, revision: snapshot.revision } : null,
      members: snapshot?.members ?? [], spaces: state.spaces, guests: snapshot?.guests ?? [],
      can, teams: snapshot?.teams ?? [], agentAccess: snapshot?.agentAccess ?? [],
      canCreate: ready && permissions.includes("workspace.write"),
      canEdit: can(["data"], "update"),
      canShare: admin && permissions.includes("workspace.share"),
      canInvite: admin && snapshot?.externalSharing === true,
      canInviteToApp: admin && snapshot?.externalSharing === true && permissions.includes("workspace.app"),
      canAsk: can(["agent"], "use") && can(["conversation"], "read"),
      reference(record) {
        const live = checkAccess();
        if (!live || live.id !== snapshot?.id) throw new AccessEnded();
        if (record && !live.rows.some(row => row.id === record.id && row.revision === record.revision)) {
          throw new Error("Check the latest record before copying its link.");
        }
        return { workspaceId: live.id, ...(record && { recordId: record.id }) };
      },
      recordPath(recordId) {
        const row = liveRead()?.snapshot?.rows.find(item => item.id === recordId);
        return row ? pathOf(row) : null;
      },
      refresh,
      async create(name) {
        const workspaceId = crypto.randomUUID();
        await save({ op: "create", workspaceId, name });
        return workspaceId;
      },
      async people() {
        checkAccess();
        const result = await request({ op: "people", workspaceId: room(workspace).workspaceId }, AbortSignal.timeout(15_000));
        if (result.kind !== "people") throw new AccessEnded();
        return result.people;
      },
      async teamOptions() {
        checkAccess();
        const result = await request({ op: "teamOptions", workspaceId: room(workspace).workspaceId }, AbortSignal.timeout(15_000));
        if (result.kind !== "teamOptions" || !checkAccess()) throw new AccessEnded();
        return result.teams;
      },
      async explain(target, recordId) {
        checkAccess();
        const scope = room(workspace);
        const result = await request({ op: "explain", ...scope, target, recordId }, AbortSignal.timeout(15_000));
        if (result.kind !== "access") throw new AccessEnded();
        if (scope.revision !== checkAccess()?.revision) throw new Error("Access changed. Check again.");
        return result.report;
      },
      share: (email, access) => typeof access === "string" ? save({ op: "share", ...room(workspace), email, role: access })
        : save({ op: "grant", ...room(workspace), email, resources: resourceRules.parse(access.resources) }),
      shareTeam: (teamId, access) => save({ op: "team", ...room(workspace), teamId, resources: resourceRules.parse(access.resources) }),
      revokeTeam: teamId => save({ op: "team", ...room(workspace), teamId, resources: null }),
      setAgentAccess: access => save({ op: "agentAccess", ...room(workspace), resources: access ? resourceRules.parse(access.resources) : null }),
      revoke: memberId => save({ op: "revoke", ...room(workspace), memberId }),
      async previewGuest(email, access, linkId) {
        checkAccess();
        if (linkId && typeof access === "string") throw new Error("Only app invitations can be edited.");
        const scope = room(workspace);
        const invitation = typeof access === "string"
          ? { op: "invite", email, collection: access } as const
          : linkId ? { op: "guestAccess", id: linkId, resources: resourceRules.parse(access.resources) } as const
          : { op: "inviteApp", email, resources: resourceRules.parse(access.resources), expiresIn: access.expiresIn ?? "7d" } as const;
        const result = await request({ op: "previewGuest", ...scope, invitation }, AbortSignal.timeout(15_000));
        if (result.kind !== "guestPreview") throw new AccessEnded();
        const { preview } = result;
        if (preview.sponsor.memberId !== memberId || preview.email !== email.trim().toLowerCase() ||
          preview.mode !== (invitation.op === "invite" ? "collection" : "app") ||
          scope.revision !== preview.revision || scope.revision !== checkAccess()?.revision) {
          throw new Error("Check the latest guest preview.");
        }
        const mutation = invitation.op === "guestAccess" ? { ...scope, ...invitation }
          : { ...scope, ...invitation, replace: preview.replace };
        return { ...preview, confirm: async () => {
          if (scope.revision !== checkAccess()?.revision) throw new Error("Check the latest guest preview.");
          await save(mutation);
        } };
      },
      invite: (email, access) => typeof access === "string" ? save({ op: "invite", ...room(workspace), email, collection: access })
        : save({ op: "inviteApp", ...room(workspace), email, expiresIn: access.expiresIn ?? "7d", resources: resourceRules.parse(access.resources) }),
      changeGuest: (id, access) => save({ op: "guestAccess", ...room(workspace), id, resources: resourceRules.parse(access.resources) }),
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

  function useCollection<T extends Fields>(space: Workspace, collection: string, accepts: (data: Fields) => data is T, parent: Path = []) {
    const { state, save } = resolve(space);
    const rows: Row<T>[] = [];
    const path = ["data", ...parent, collection];
    const location = parent.length ? { parent: [...parent] } : {};
    let rejected = 0;
    for (const item of state.snapshot?.rows ?? []) {
      if (item.collection !== collection || !samePath(item.parent ?? [], parent)) continue;
      if (!accepts(item.data)) { rejected++; continue; }
      rows.push({ ...item, path: pathOf(item), data: item.data });
    }
    function put(data: T, row?: Row<T>) {
      if (!accepts(data)) throw new Error("Check this record before saving.");
      return save({ op: "put", workspaceId: room(space).workspaceId, collection, data, ...location,
        id: row?.id ?? crypto.randomUUID(), expected: row?.revision ?? 0 });
    }
    return {
      path, rows, rejected, create: (data: T) => put(data), update: (row: Row<T>, data: T) => put(data, row),
      remove: (row: Row<T>) => save({ op: "remove", workspaceId: room(space).workspaceId, collection, ...location, id: row.id, expected: row.revision }),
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
        prepare(message, { records }) {
          if (!space.canAsk || !snapshot) return null;
          const refs = workspaceSelection.safeParse(records.map(({ id, revision }) => ({ id, revision })));
          if (!refs.success) return null;
          const rows = selectedRecords(snapshot.rows, refs.data);
          if (!rows) return null;
          const { bytes } = workspaceInput({
            workspace: snapshot.name, members: [], records: rows, history: [], requester: memberId, request: message.trim(),
          });
          return {
            bytes, limit: workspaceInputLimit,
            send: ({ model, collect }) => save({ op: "send", ...room(space), message, model, collect, records: refs.data }),
          };
        },
        send: (message, { model, collect }) => save({ op: "send", ...room(space), message, model, collect }),
        async stop() {
          if (!snapshot?.pending) throw new Error("There’s no active turn.");
          await save({ op: "stop", workspaceId: room(space).workspaceId, turnId: snapshot.pending.id });
        },
      };
    },
  };
}
