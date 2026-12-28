import { createExtensionPolicy, hasInlineAttachment, type ExtensionPolicy, type PolicyDecision } from "@openwork/types/extension-points";
import { ApiError } from "./errors.js";
import type { MatchedRoute, RequestContext } from "./routes/registry.js";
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

export type ServerPermissionPolicies = {
  "attachments.add"?: readonly ExtensionPolicy<PermissionFacts>[];
  "workspace.request"?: readonly ExtensionPolicy<RequestFacts>[];
};

function requirePass(decision: PolicyDecision) {
  if (decision === "pass") return;
  if (decision === "ask") throw new ApiError(403, "permission_required", "This action requires approval.");
  throw new ApiError(403, "permission_denied", "This action is not permitted.");
}

function proxyRoute(path: string): string {
  const route = decodeURIComponent(path).replace(/^\/opencode2?(?:\/api)?(?=\/|$)/, "").replace(/\/+$/, "");
  if (route === "/session") return "/session";
  if (/^\/session\/[^/]+$/.test(route)) return "/session/:id";
  const operation = /^\/session\/[^/]+\/(message|prompt|prompt_async|command|generate|abort|interrupt|model|agent|permission)$/.exec(route);
  return operation ? `/session/:id/${operation[1]}` : "/*";
}

export function createServerPermissions(config: ServerConfig, policies?: ServerPermissionPolicies) {
  if (!policies) return;
  const attachments = createExtensionPolicy<PermissionFacts>(
    { id: "attachments.add", version: 1, kind: "policy" }, policies["attachments.add"], { timeoutMs: 2500 },
  );
  const requests = createExtensionPolicy<RequestFacts>(
    { id: "workspace.request", version: 1, kind: "policy" }, policies["workspace.request"],
  );
  const checkAttachments = attachments.describe().keys.length > 0;
  const checkRequests = requests.describe().keys.length > 0;
  if (!checkAttachments && !checkRequests) return;

  function configuredId(id?: string) {
    const key = id?.trim();
    return config.workspaces.find((item) => item.id === key)?.id;
  }

  function facts(actor: Actor | undefined, id?: string): PermissionFacts {
    return { workspaceId: id ?? null, actor: actor?.type ?? "remote", scope: actor?.scope ?? "viewer" };
  }

  async function assertAttachment(caller: PermissionFacts, signal: AbortSignal) {
    requirePass(await attachments.decide(caller, signal));
  }

  return {
    inbox: checkAttachments
      ? (ctx: RequestContext) => assertAttachment(facts(ctx.actor, configuredId(ctx.params.id)), ctx.request.signal)
      : undefined,

    async workspace(route: MatchedRoute, actor: Actor | undefined, signal: AbortSignal) {
      if (!checkRequests) return;
      const template = route.template;
      if (!/^\/workspaces?(?:\/|$)/.test(template)) return;
      requirePass(await requests.decide({
        ...facts(actor, configuredId(route.params.id)), surface: "workspace", method: route.method, route: template,
      }, signal));
    },

    async proxy(request: Request, actor: Actor, workspaceId: string | undefined, path: string, body: unknown) {
      const caller = facts(actor, workspaceId);
      if (checkRequests) {
        const method = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(request.method) ? request.method : "OTHER";
        requirePass(await requests.decide({
          ...caller, surface: path.startsWith("/opencode2") ? "opencode2" : "opencode", method, route: proxyRoute(path),
        }, request.signal));
      }
      if (checkAttachments && hasInlineAttachment(body)) await assertAttachment(caller, request.signal);
    },
  };
}
