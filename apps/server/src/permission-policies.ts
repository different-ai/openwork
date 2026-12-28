import { createExtensionPolicy, dispatchExtensionAction, type ExtensionPolicy, type PolicyDecision } from "@openwork/types/extension-points";
import { ApiError } from "./errors.js";
import { managementAccess, type ManagementAccess } from "./management-access.js";
import type { AuthMode, MatchedRoute, RequestContext } from "./routes/registry.js";
import type { TokenService } from "./tokens.js";
import type { Actor, ServerConfig, TokenScope } from "./types.js";

type PermissionFacts = {
  workspaceId: string | null;
  actor: Actor["type"];
  scope: TokenScope;
};

type RequestFacts = PermissionFacts & {
  surface: "workspace" | "opencode" | "opencode2";
  method: string;
  route: string;
};

export type ServerRequestFacts = Readonly<{
  surface: RequestFacts["surface"] | "server";
  method: string;
  route: string;
  auth: AuthMode;
  workspaceId: string | null;
  actor: Actor["type"] | "unresolved";
  scope: TokenScope | null;
}>;

export type ServerManagementFacts = ServerRequestFacts & ManagementAccess;
export type ConfirmServerRequest = (facts: ServerRequestFacts & Partial<ManagementAccess>, signal: AbortSignal) => Promise<boolean>;

export type ServerPermissionPolicies = {
  "server.request"?: readonly ExtensionPolicy<ServerRequestFacts>[];
  "server.management"?: readonly ExtensionPolicy<ServerManagementFacts>[];
  "attachments.add"?: readonly ExtensionPolicy<PermissionFacts>[];
  "workspace.request"?: readonly ExtensionPolicy<RequestFacts>[];
};

function requirePass(decision: PolicyDecision) {
  if (decision === "pass") return;
  if (decision === "ask") throw new ApiError(403, "permission_required", "This action requires approval.");
  throw new ApiError(403, "permission_denied", "This action is not permitted.");
}

function hasInlineAttachment(body: unknown): boolean {
  const pending = [body];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== "object") continue;
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item === "object") pending.push(item);
      continue;
    }
    for (const [key, entry] of Object.entries(value)) {
      if ((key === "type" || key === "kind") && typeof entry === "string"
        && /^(?:file|image|image_url|input_file|input_image)$/i.test(entry)) return true;
      if ((key === "files" || key === "images" || key === "attachments") && Array.isArray(entry) && entry.length) return true;
      if ((key === "image" || key === "image_url" || key === "file") && entry && typeof entry === "string") return true;
      if ((key === "url" || key === "uri") && typeof entry === "string" && /^(?:data|file):/i.test(entry)) return true;
      if (entry && typeof entry === "object") pending.push(entry);
    }
  }
  return false;
}

function enginePath(path: string): string {
  return decodeURIComponent(path).replace(/\/+/g, "/").replace(/^\/opencode2?(?:\/api)?(?=\/|$)/, "").replace(/\/+$/, "");
}

function proxyRoute(route: string): string {
  if (route === "/session") return "/session";
  if (/^\/session\/[^/]+$/.test(route)) return "/session/:id";
  const operation = /^\/session\/[^/]+\/(message|prompt|prompt_async|command|generate|abort|interrupt|model|agent|permission)$/.exec(route);
  return operation ? `/session/:id/${operation[1]}` : "/*";
}

export function createServerPermissions(
  config: ServerConfig, tokens: TokenService, policies?: ServerPermissionPolicies, confirm?: ConfirmServerRequest,
) {
  if (!policies) return;
  const server = createExtensionPolicy<ServerRequestFacts>(
    { id: "server.request", version: 1, kind: "policy" }, policies["server.request"],
  );
  const management = createExtensionPolicy<ServerManagementFacts>(
    { id: "server.management", version: 1, kind: "policy" }, policies["server.management"],
  );
  const attachments = createExtensionPolicy<PermissionFacts>(
    { id: "attachments.add", version: 1, kind: "policy" }, policies["attachments.add"],
  );
  const requests = createExtensionPolicy<RequestFacts>(
    { id: "workspace.request", version: 1, kind: "policy" }, policies["workspace.request"],
  );
  const checkAttachments = attachments.describe().keys.length > 0;
  const checkRequests = requests.describe().keys.length > 0;
  const checkServer = server.describe().keys.length > 0;
  const checkManagement = management.describe().keys.length > 0;
  if (!checkServer && !checkAttachments && !checkRequests && !checkManagement) return;

  function configuredId(id?: string) {
    const key = id?.trim();
    return config.workspaces.find((item) => item.id === key)?.id;
  }

  function facts(actor: Actor | undefined, id?: string): PermissionFacts {
    return { workspaceId: id ?? null, actor: actor?.type ?? "remote", scope: actor?.scope ?? "viewer" };
  }

  async function admit(
    route: Pick<ServerRequestFacts, "method" | "surface" | "route" | "auth" | "workspaceId">,
    actor: Actor | undefined, signal: AbortSignal, recheck: () => Promise<void>,
    engine?: string,
  ) {
    const operation = checkManagement ? managementAccess(route.method, route.route, engine) : undefined;
    if (!checkServer && !operation) return;
    const scope = actor?.scope;
    const hash = actor?.tokenHash;
    const result = await dispatchExtensionAction<ServerRequestFacts, void>({
      async decide(facts, signal) {
        const request = await server.decide(facts, signal);
        if (!operation || request === "deny") return request;
        const setting = await management.decide({ ...facts, ...operation }, signal);
        return setting === "pass" ? request : setting;
      },
      confirm: actor && confirm ? async (facts, signal) => {
        try {
          const prompt = operation ? Object.freeze({ ...facts, ...operation }) : facts;
          if (await confirm(prompt, signal) !== true || signal.aborted) return false;
          await recheck();
          return true;
        } catch { return false; }
      } : undefined,
    }, {
      facts: { ...route, actor: actor?.type ?? "unresolved", scope: scope ?? null },
      signal,
      authorized: () => actor?.type !== "remote" || (!!hash && !!scope && tokens.hasActiveScope(hash, scope)),
      execute: () => {},
    });
    if (result.status === "cancelled") throw new ApiError(499, "request_aborted", "Request was canceled");
    if (result.status !== "completed") requirePass(result.status === "confirmation-required" ? "ask" : "deny");
  }

  async function assertAttachment(caller: PermissionFacts, signal: AbortSignal) {
    requirePass(await attachments.decide(caller, signal));
  }

  return {
    inbox: checkAttachments
      ? (ctx: RequestContext) => assertAttachment(facts(ctx.actor, configuredId(ctx.params.id)), ctx.request.signal)
      : undefined,

    async route(route: MatchedRoute, actor: Actor | undefined, signal: AbortSignal) {
      const template = route.template;
      if (template === "/health" || template === "/w/:id/health") return;
      const workspace = /^\/workspaces?(?:\/|$)/.test(template);
      const id = configuredId(workspace ? route.params.id : route.params.workspaceId);
      async function checkWorkspace() {
        if (!workspace || !checkRequests) return;
        requirePass(await requests.decide({
          ...facts(actor, id), surface: "workspace", method: route.method, route: template,
        }, signal));
      }
      if (workspace && checkRequests) await checkWorkspace();
      if (checkServer || checkManagement) await admit({
        method: route.method, surface: workspace ? "workspace" : "server", route: template,
        auth: route.auth, workspaceId: id ?? null,
      }, actor, signal, checkWorkspace);
    },

    async proxy(request: Request, actor: Actor, workspaceId: string | undefined, path: string, body: unknown) {
      const caller = facts(actor, workspaceId);
      const attachment = checkAttachments && hasInlineAttachment(body);
      if (attachment) await assertAttachment(caller, request.signal);
      if (checkRequests || checkServer || checkManagement) {
        const method = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(request.method) ? request.method : "OTHER";
        const surface = path.startsWith("/opencode2") ? "opencode2" : "opencode";
        const engine = enginePath(path);
        const route = proxyRoute(engine);
        if (checkRequests) requirePass(await requests.decide({ ...caller, method, surface, route }, request.signal));
        if (checkServer || checkManagement) await admit({ ...caller, method, surface, route, auth: "client" }, actor, request.signal, async () => {
          if (attachment) await assertAttachment(caller, request.signal);
          if (checkRequests) requirePass(await requests.decide({ ...caller, method, surface, route }, request.signal));
        }, engine);
      }
    },
  };
}
