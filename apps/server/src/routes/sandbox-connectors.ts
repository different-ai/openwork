import { ApiError } from "../errors.js";
import { listSandboxConnectors, sandboxConnectorUpdateSchema, setSandboxConnector } from "../sandbox-connectors.js";
import type { ServerConfig, TokenScope, WorkspaceInfo } from "../types.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

export function registerSandboxConnectorRoutes(options: {
  routes: Route[];
  config: ServerConfig;
  readJsonBody: (request: Request) => Promise<unknown>;
  ensureWritable: (config: ServerConfig) => void;
  requireClientScope: (ctx: RequestContext, required: TokenScope) => void;
  resolveWorkspaceWithoutBootstrap: (config: ServerConfig, id: string) => Promise<WorkspaceInfo>;
  approveAndAudit: (ctx: RequestContext, workspace: WorkspaceInfo, summary: string, write: () => Promise<void>) => Promise<void>;
  applyConnectors: (workspace: WorkspaceInfo) => void;
}): void {
  const { routes, config, readJsonBody, ensureWritable, requireClientScope, resolveWorkspaceWithoutBootstrap, approveAndAudit, applyConnectors } = options;
  const respond = async (workspace: WorkspaceInfo) => Response.json(await listSandboxConnectors(config, workspace.id), { headers: { "Cache-Control": "no-store" } });

  addRoute(routes, "GET", "/workspace/:id/sandbox-connectors", "client", async (ctx) =>
    respond(await resolveWorkspaceWithoutBootstrap(config, ctx.params.id)));

  addRoute(routes, "PUT", "/workspace/:id/sandbox-connectors", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspaceWithoutBootstrap(config, ctx.params.id);
    const update = sandboxConnectorUpdateSchema.safeParse(await readJsonBody(ctx.request));
    if (!update.success) throw new ApiError(400, "invalid_payload", "Choose a connector to turn on or off.");
    const { name, allowed } = update.data;
    await approveAndAudit(ctx, workspace, `${allowed ? "Allow" : "Block"} connector ${name} while Force OpenWork Sandbox is on`, async () => {
      if (!await setSandboxConnector(config, workspace.id, update.data)) {
        throw new ApiError(409, "sandbox_connector_unavailable", "This connector can’t be used with Force OpenWork Sandbox.");
      }
    });
    applyConnectors(workspace);
    return respond(workspace);
  });
}
