import { useRef } from "react";
import { useWorkspaceChannel } from "@openwork/ui/workspace-channel";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExtensionManifest } from "@openwork/types/extensions";
import { registerItemSource } from "./extension-items";
import {
  applyWorkspacePatch, type LiveRead, pathOf, permits, roleRules, samePath, resourceRules, type Path, type Action,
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
  superseded?: () => boolean;
  source?: { id: string; name: string; signal: AbortSignal };
};
type Read = {
  cursor?: string; snapshot?: WorkspaceSnapshot; layout?: string; presence?: string; online: string[]; spaces: Workspace["spaces"];
  activity?: Extract<WorkspaceResult, { kind: "sync" }>["activity"];
  revoked?: boolean;
};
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

class LegacyRead extends Error {}

class AccessEnded extends Error {
  constructor(readonly reason: "access-ended" | "update-required" = "access-ended") {
    super(reason === "update-required" ? "Update this extension to continue." : "You no longer have access to this workspace.");
  }
}

function room(workspace: Workspace) {
  if (!workspace.current) throw new AccessEnded();
  return { workspaceId: workspace.current.id, revision: workspace.current.revision };
}

export function workspaceHooks(connection: Connection): WorkspaceHooks {
  const { memberId, permissions, current } = connection;
  const superseded = () => connection.superseded?.() === true;
  const noLongerCurrent = () => new AccessEnded(superseded() ? "update-required" : "access-ended");
  const session = crypto.randomUUID();
  const scopes = new WeakMap<Workspace, Scope>();
  const empty: Read = { online: [], spaces: [] };
  function resolve(workspace: Workspace) {
    const scope = scopes.get(workspace);
    if (!scope) throw new AccessEnded();
    return scope;
  }

  async function request(operation: WorkspaceOperation, signal: AbortSignal, live?: LiveRead): Promise<WorkspaceResult> {
    if (!current()) throw noLongerCurrent();
    const input = workspaceRequest.safeParse({ memberId, operation });
    if (!input.success) throw new Error("Check the values and lengths, then try again.");
    const response = await connection.send(JSON.stringify({ ...input.data, live }), signal, workspaceEndpoint(input.data.operation));
    const payload: unknown = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!current()) throw noLongerCurrent();
    if (response.ok) return workspaceResult.parse(payload);
    const code = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string" ? payload.error : "";
    if (live && response.status === 400) throw new LegacyRead();
    if (response.status === 403 && code === "workspace_update_required") throw new AccessEnded("update-required");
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
    const { channel, connection: link } = useWorkspaceChannel(client, JSON.stringify(key), {
      refresh() { void client.refetchQueries({ queryKey: key, exact: true }); },
      ended() { client.setQueryData<Read>(key, saved => saved && { ...empty, revoked: true }); },
      enabled: !!connection.source, lifetime: connection.source?.signal,
      presence: !!id && permissions.includes("workspace.presence"),
    });
    const outdated = link.state === "update-required" || superseded();
    const closed = link.state === "access-ended" || link.state === "update-required";
    const ended = closed || outdated;
    const query = useQuery<Read>({
      queryKey: key, retry: false, gcTime: 0, enabled: !closed,
      staleTime: channel.live() ? Infinity : 8000, refetchOnWindowFocus: false,
      refetchInterval: query => query.state.data?.revoked || channel.live() ? false : query.state.error ? 3000 : id ? 250 : 5000,
      refetchIntervalInBackground: true,
      queryFn: async ({ signal }) => {
        const previous = force.current ? undefined : client.getQueryData<Read>(key);
        force.current = false;
        const operation: WorkspaceOperation = id ? {
          op: "sync", workspaceId: id, present: channel.present(), cursor: previous?.cursor,
        } : { op: "list" };
        let live = channel.request();
        if (live && previous?.layout && previous.snapshot) {
          live.known = { revision: previous.snapshot.revision, layout: previous.layout, presence: previous.presence };
        }
        try {
          let read = await request(operation, signal, live).catch(error => {
            if (!(error instanceof LegacyRead)) throw error;
            channel.legacy();
            live = undefined;
            return request(operation, signal);
          });
          if (!id && read.kind === "index") {
            channel.accept(live, read.live);
            if (channel.ended()) return { ...empty, revoked: true };
            return { ...empty, spaces: read.spaces };
          }
          if (read.kind !== "sync" || !id) throw new AccessEnded();
          let snapshot = read.snapshot;
          if (read.patch) {
            snapshot = previous?.snapshot && applyWorkspacePatch(previous.snapshot, read.revision, read.patch);
            const stalePresence = read.patch.retainPresence && (!read.presence || read.presence !== previous?.presence);
            if (!snapshot || !read.layout || read.layout !== previous?.layout || stalePresence) {
              live = live && { ...live, known: undefined };
              read = await request({ op: "sync", workspaceId: id, present: channel.present() }, signal, live);
              if (read.kind !== "sync" || !read.snapshot) throw new AccessEnded();
              snapshot = read.snapshot;
            }
          } else snapshot ??= previous?.snapshot;
          if (!snapshot || snapshot.id !== id || snapshot.revision !== read.revision) throw new AccessEnded();
          const answerDue = snapshot.pending && Date.parse(snapshot.pending.expiresAt);
          const deadline = Math.min(read.legacyUntil ?? Infinity, answerDue ?? Infinity);
          channel.accept(live, read.live, read.patch ? "patch" : read.snapshot ? "snapshot" : undefined,
            Number.isFinite(deadline) ? deadline : undefined);
          if (channel.ended()) return { ...empty, revoked: true };
          const roster = read.patch?.retainPresence && previous ? previous : read;
          return { cursor: read.cursor, snapshot, layout: read.layout, presence: read.presence,
            online: roster.online, activity: roster.activity, spaces: [] };
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof AccessEnded) {
            channel.revoke(error.reason);
            return { ...empty, revoked: true };
          }
          channel.failed();
          throw error;
        }
      },
    });
    const ready = current() && !ended && !query.data?.revoked && link.state !== "offline" &&
      query.isSuccess && !query.isPaused && !query.isStale;
    function liveRead() {
      const live = client.getQueryState<Read>(key);
      if (!ready || !current() || !live?.data || live.data.revoked || live.status !== "success" || live.fetchStatus === "paused" ||
        channel.ended() || channel.read().state === "offline" || !channel.live() && Date.now() - live.dataUpdatedAt > 8000) return;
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
        if (current() && client.getQueryState(key)) {
          if (channel.live()) await query.refetch();
          else await refresh();
        }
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
      status: ready ? "ready" : outdated ? "offline" : !current() || ended || query.data?.revoked ? "revoked" : query.isLoading ? "loading" : "offline",
      connection: outdated ? { ...link, state: "update-required" } : link,
      setActivity(record, writing) {
        const item = record && snapshot?.rows.find(row => row.id === record.id && row.revision === record.revision);
        if (!item || !can(pathOf(item), "update") || !can(["people"], "read") || !permissions.includes("workspace.presence")) {
          channel.setActivity();
          return;
        }
        channel.setActivity(item.id, writing);
      },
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
    usePresence(space, options) {
      const { online, activity } = resolve(space).state;
      return space.members.flatMap(person => {
        const info = activity?.find(item => item.memberId === person.memberId);
        return online.includes(person.memberId) || (options?.includeIdle && info) ? [{ ...person, ...info }] : [];
      });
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
