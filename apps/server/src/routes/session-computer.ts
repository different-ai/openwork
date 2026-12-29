import { sessionComputerSelectRequestSchema, type SessionComputerState } from "@openwork/types/computer-picker";
import { defaultComputerPicker } from "../computers/picker.js";
import type { EngineV2Preview } from "../engine-v2-preview.js";
import { ApiError } from "../errors.js";
import { createV2SessionHomes, nativeSession, nativeSessionDirectory } from "../opencode-v2-session-home.js";
import { loopbackFetch } from "../server-fetch.js";
import type { ServerConfig, TokenScope, WorkspaceInfo } from "../types.js";
import { addRoute, type RequestContext, type Route } from "./registry.js";

const privateJson = (value: unknown) => Response.json(value, { headers: { "Cache-Control": "no-store" } });
const sessionNotFound = () => new ApiError(404, "session_not_found", "Session not found");
const sessionUnavailable = () => new ApiError(503, "session_unavailable", "OpenWork couldn't check where this chat runs. Try again in a moment.");
const nativeId = /^ses_[A-Za-z0-9_-]+$/;

type RouteDependencies = {
  engineV2Preview: Pick<EngineV2Preview, "connection"> & { status(): { chatRouting?: boolean } };
  resolveWorkspaceWithoutBootstrap(config: ServerConfig, id: string): Promise<WorkspaceInfo>;
  ensureWritable(config: ServerConfig): void;
  requireClientScope(ctx: RequestContext, required: TokenScope): void;
};

async function resolveSessionTarget(config: ServerConfig, preview: RouteDependencies["engineV2Preview"], workspace: WorkspaceInfo, sessionId: string, signal: AbortSignal) {
  if (!nativeId.test(sessionId)) throw sessionNotFound();
  const connection = preview.connection();
  if (!connection) throw sessionUnavailable();
  const authorization = `Basic ${Buffer.from(`${connection.username}:${connection.password}`).toString("base64")}`;
  const readNative = async (path: string): Promise<unknown> => {
    const url = new URL(path, connection.url);
    url.searchParams.set("location[directory]", workspace.path);
    const response = await loopbackFetch(url, {
      headers: { authorization }, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    }).catch(() => { throw sessionUnavailable(); });
    if (response.status === 404) throw sessionNotFound();
    if (!response.ok) throw sessionUnavailable();
    return response.json().catch(() => { throw sessionUnavailable(); });
  };

  const homes = createV2SessionHomes(config, readNative);
  const seen = new Set<string>();
  let rootId = sessionId;
  while (!seen.has(rootId) && seen.size < 32) {
    seen.add(rootId);
    const payload = await readNative(`/api/session/${encodeURIComponent(rootId)}`);
    const session = nativeSession(payload);
    if (!session || session.id !== rootId) throw sessionUnavailable();
    if (!session.parentID) {
      const directory = nativeSessionDirectory(payload);
      const home = directory === null ? await homes.stored(rootId) : await homes.resolve(payload);
      const expectedHome = await homes.canonical(workspace.path);
      const sessionHome = rootId === sessionId ? home : await homes.stored(sessionId);
      if (home !== expectedHome || (sessionHome !== null && sessionHome !== expectedHome)) throw sessionNotFound();
      return { directory: directory ?? workspace.path, rootId };
    }
    if (typeof session.parentID !== "string" || !nativeId.test(session.parentID)) throw sessionUnavailable();
    rootId = session.parentID;
  }
  throw sessionUnavailable();
}

export function registerSessionComputerRoutes(
  routes: Route[], config: ServerConfig, picker = defaultComputerPicker(config),
  { engineV2Preview, resolveWorkspaceWithoutBootstrap, ensureWritable, requireClientScope }: RouteDependencies,
): void {
  addRoute(routes, "GET", "/workspace/:id/computers", "client", async (ctx) => {
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspaceWithoutBootstrap(config, ctx.params.id);
    const sessionId = ctx.url.searchParams.get("sessionId");
    if (!sessionId && !engineV2Preview.status().chatRouting) {
      return privateJson({ status: "unavailable", computers: [], selectedId: null, lockedReason: null, lockedCode: null, sandboxMode: null } satisfies SessionComputerState);
    }
    const target = sessionId !== null
      ? await resolveSessionTarget(config, engineV2Preview, workspace, sessionId, ctx.request.signal)
      : { directory: workspace.path, rootId: null };
    return privateJson(await picker.state(target.directory, target.rootId));
  });

  addRoute(routes, "PUT", "/workspace/:id/session/:sessionId/computer", "client", async (ctx) => {
    ensureWritable(config);
    requireClientScope(ctx, "collaborator");
    const workspace = await resolveWorkspaceWithoutBootstrap(config, ctx.params.id);
    const body: unknown = await ctx.request.json().catch(() => { throw new ApiError(400, "invalid_json", "Invalid JSON body"); });
    const parsed = sessionComputerSelectRequestSchema.safeParse(body);
    if (!parsed.success) throw new ApiError(400, "invalid_payload", "Choose a valid computer.");
    if (parsed.data.access) requireClientScope(ctx, "owner");
    const target = await resolveSessionTarget(config, engineV2Preview, workspace, ctx.params.sessionId, ctx.request.signal);
    if (parsed.data.access) return privateJson(await picker.select(target.directory, target.rootId, parsed.data.computerId, parsed.data.access));
    return privateJson(await picker.select(target.directory, target.rootId, parsed.data.computerId));
  });
}
