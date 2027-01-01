import type { z } from "zod";
import { ApiError } from "../errors.js";
import { createLocalAutomationSchema, localAutomations, updateLocalAutomationSchema } from "../local-automations.js";
import type { ServerConfig, TokenScope } from "../types.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

export function registerLocalAutomationRoutes(options: {
  routes: Route[];
  config: ServerConfig;
  jsonResponse: (data: unknown, status?: number) => Response;
  readJsonBody: (request: Request) => Promise<unknown>;
  ensureWritable: (config: ServerConfig) => void;
  requireClientScope: (ctx: RequestContext, required: TokenScope) => void;
  resolveWorkspaceWithoutBootstrap: (config: ServerConfig, id: string) => Promise<unknown>;
}): void {
  const { routes, config, jsonResponse } = options;

  const read = (path: string, handler: (ctx: RequestContext) => unknown) =>
    addRoute(routes, "GET", path, "client", async (ctx) => jsonResponse(await handler(ctx)));

  const write = (method: "POST" | "PATCH" | "DELETE", path: string, handler: (ctx: RequestContext) => Promise<unknown>) =>
    addRoute(routes, method, path, "client", async (ctx) => {
      options.ensureWritable(config);
      options.requireClientScope(ctx, "collaborator");
      return jsonResponse(await handler(ctx));
    });

  const body = async <T>(ctx: RequestContext, schema: z.ZodType<T>): Promise<T> => {
    const parsed = schema.safeParse(await options.readJsonBody(ctx.request));
    if (parsed.success) return parsed.data;
    throw new ApiError(400, "invalid_payload", parsed.error.issues[0]?.message ?? "The automation is not valid.", {
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
    });
  };

  read("/local-automations", () => localAutomations(config).list());
  write("POST", "/local-automations", async (ctx) => {
    const definition = await body(ctx, createLocalAutomationSchema);
    await options.resolveWorkspaceWithoutBootstrap(config, definition.workspaceId);
    return localAutomations(config).create(definition);
  });
  read("/local-automations/:id", (ctx) => localAutomations(config).get(ctx.params.id));
  write("PATCH", "/local-automations/:id", async (ctx) => {
    const changes = await body(ctx, updateLocalAutomationSchema);
    if (changes.workspaceId) await options.resolveWorkspaceWithoutBootstrap(config, changes.workspaceId);
    return localAutomations(config).update(ctx.params.id, changes);
  });
  write("DELETE", "/local-automations/:id", (ctx) => localAutomations(config).setState(ctx.params.id, "archived"));
  write("POST", "/local-automations/:id/activate", (ctx) => localAutomations(config).setState(ctx.params.id, "active"));
  write("POST", "/local-automations/:id/deactivate", (ctx) => localAutomations(config).setState(ctx.params.id, "inactive"));
  write("POST", "/local-automations/:id/run", (ctx) => localAutomations(config).runNow(ctx.params.id));
  read("/local-automations/:id/runs", (ctx) => localAutomations(config).runs(ctx.params.id));
  read("/local-automation-runs/:id", (ctx) => localAutomations(config).receipt(ctx.params.id));
  write("POST", "/local-automation-runs/:id/cancel", (ctx) => localAutomations(config).cancel(ctx.params.id));
}
