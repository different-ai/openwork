import { z } from "zod";
import { ApiError } from "../errors.js";
import { scopeSchema, type CorrectionScope } from "../module-speech.js";
import { isModuleUiRequest, type UiSurfaceSession } from "../ui-control.js";
import { isRecord } from "../workspace-kv-store.js";
import type { TokenScope, UiControlKind } from "../types.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

type JsonResponse = (data: unknown, status?: number) => Response;
type ReadJsonBody = (request: Request) => Promise<Record<string, unknown>>;

interface RegisterUiControlRoutesOptions {
  routes: Route[];
  jsonResponse: JsonResponse;
  readJsonBody: ReadJsonBody;
  requireClientScope: (ctx: RequestContext, required: TokenScope) => void;
  cachedPersonalAgentsEnabled: () => boolean;
  sessionGeneration: () => number;
  allowsModules: (scope: CorrectionScope) => Promise<boolean>;
}

function isUiControlKind(value: unknown): value is UiControlKind {
  return value === "context" || value === "query" || value === "command";
}

const registration = z.strictObject({ workspaceId: z.string().min(1).max(256), scope: scopeSchema });
const target = z.strictObject({ surfaceId: z.uuid(), epoch: z.uuid() });
const lease = target.extend({ lease: z.uuid() });

function unavailable() {
  return new ApiError(404, "ui_surface_unavailable", "OpenWork surface unavailable");
}

export function registerUiControlRoutes(options: RegisterUiControlRoutesOptions): void {
  const { routes, readJsonBody, requireClientScope } = options;
  const jsonResponse = (data: unknown) => {
    const response = options.jsonResponse(data);
    response.headers.set("Cache-Control", "no-store");
    return response;
  };
  const session = (ctx: RequestContext): UiSurfaceSession => {
    const actor = ctx.actor;
    const bearer = ctx.request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!actor?.tokenHash || !actor.scope || !bearer) throw unavailable();
    const generation = options.sessionGeneration();
    return {
      owner: actor.scope + "/" + actor.tokenHash,
      generation,
      current: workspaceId => !ctx.request.signal.aborted && generation === options.sessionGeneration()
        && ctx.config.workspaces.some(item => item.id === workspaceId),
      authorize: async scope => {
        try {
          return await options.allowsModules(scope) && await ctx.tokens.scopeForToken(bearer) === actor.scope;
        } catch { return false; }
      },
    };
  };

  addRoute(routes, "GET", "/experimental/ui-control/surfaces", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    return jsonResponse({ surfaces: await ctx.uiControl.list(session(ctx)) });
  });

  addRoute(routes, "POST", "/experimental/ui-control/surfaces", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const caller = session(ctx);
    const body = registration.safeParse(await readJsonBody(ctx.request));
    if (!body.success) throw unavailable();
    const surface = await ctx.uiControl.register(caller, body.data);
    if (!surface) throw unavailable();
    return jsonResponse(surface);
  });

  addRoute(routes, "POST", "/experimental/ui-control/surfaces/close", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const caller = session(ctx);
    const body = lease.safeParse(await readJsonBody(ctx.request));
    if (!body.success || !ctx.uiControl.close({ session: caller, surface: body.data })) throw unavailable();
    return jsonResponse({ ok: true });
  });

  addRoute(routes, "POST", "/experimental/ui-control/surfaces/pending", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const caller = session(ctx);
    const body = lease.safeParse(await readJsonBody(ctx.request));
    if (!body.success) throw unavailable();
    const access = { session: caller, surface: body.data };
    const items = await ctx.uiControl.pending({ wait: ctx.url.searchParams.get("wait") === "1", signal: ctx.request.signal, access });
    if (!ctx.uiControl.active(access)) throw unavailable();
    return jsonResponse({ items });
  });

  addRoute(routes, "POST", "/experimental/ui-control/request", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const generation = options.sessionGeneration();
    const body = await readJsonBody(ctx.request);
    if (!isRecord(body) || !isUiControlKind(body.kind)) {
      throw new ApiError(400, "invalid_ui_control_request", "UI control request kind must be context, query, or command");
    }
    const moduleAction = isModuleUiRequest(body.input);
    const selector = target.optional().safeParse(body.target);
    if (!selector.success || (!moduleAction && selector.data) || (moduleAction && body.kind === "context")) {
      throw new ApiError(400, "invalid_ui_control_target", "Provide a valid surface ID and epoch for a module request");
    }
    if (moduleAction && generation !== options.sessionGeneration()) throw unavailable();
    const result = await ctx.uiControl.request(body.kind, body.input, moduleAction
      ? { session: session(ctx), target: selector.data, signal: ctx.request.signal } : undefined);
    if (body.kind === "context" && isRecord(result)) {
      const context = result.context;
      const output = options.cachedPersonalAgentsEnabled() ? { ...result, personalAgentsEnabled: true } : result;
      if (isRecord(context) && Array.isArray(context.availableAffordances) &&
          context.availableAffordances.some(isModuleUiRequest) && !(await ctx.uiControl.list(session(ctx))).length) {
        return jsonResponse({ ...output, context: {
          ...context, availableAffordances: context.availableAffordances.filter(item => !isModuleUiRequest(item)),
        } });
      }
      return jsonResponse(output);
    }
    return jsonResponse(result);
  });

  addRoute(routes, "GET", "/experimental/ui-control/pending", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const items = await ctx.uiControl.pending({ wait: ctx.url.searchParams.get("wait") === "1", signal: ctx.request.signal });
    return jsonResponse({ items });
  });

  addRoute(routes, "POST", "/experimental/ui-control/:id/reply", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const body = await readJsonBody(ctx.request);
    if (!isRecord(body)) throw unavailable();
    if (body.surface !== undefined) {
      const proof = lease.safeParse(body.surface);
      if (!proof.success || !await ctx.uiControl.replySurface(ctx.params.id, body.result, { session: session(ctx), surface: proof.data })) {
        throw unavailable();
      }
    } else if (!ctx.uiControl.reply(ctx.params.id, body.result)) {
      throw new ApiError(404, "ui_control_request_not_found", "UI control request not found");
    }
    return jsonResponse({ ok: true });
  });
}
