import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { modulePreviewMode } from "./module-preview.js";
import { ApiError } from "./errors.js";
import type { ManagedOpencodeV2Server } from "./managed-opencode-v2.js";
import { MCP_READINESS_RPC_ID } from "./opencode-v2-mcp-readiness.js";
import type { WorkspaceInfo } from "./types.js";

export const PREVIEW_MCP_NAME = "modules";
const specification = z.strictObject({
  directory: z.string().refine(isAbsolute),
  token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  origin: z.url().refine(text => {
    const url = new URL(text);
    return text === url.origin && url.protocol === "http:" && url.hostname === "127.0.0.1" && Number(url.port) >= 1024;
  }),
});
type Workspace = Pick<WorkspaceInfo, "id" | "path" | "workspaceType" | "baseUrl">;

function pinnedDirectory(directory: string) {
  const path = realpathSync(directory);
  const pin = statSync(path, { bigint: true });
  if (!pin.isDirectory()) throw new Error();
  return (candidate: string) => {
    try {
      if (!isAbsolute(candidate) || realpathSync(candidate) !== path || realpathSync(directory) !== path) return false;
      const info = statSync(path, { bigint: true });
      return info.isDirectory() && pin.dev === info.dev && pin.ino === info.ino;
    } catch {
      return false;
    }
  };
}

export function takePreviewMcp(env: NodeJS.ProcessEnv, registry: { host?: string; workspaces: readonly Workspace[] }) {
  const raw = env.OPENWORK_DEV_MODULE_MCP;
  delete env.OPENWORK_DEV_MODULE_MCP;
  if (raw === undefined) return;
  if (modulePreviewMode(env, registry.host) !== "current") {
    throw new Error("Module tools need an isolated local OpenWork server.");
  }
  try {
    const { directory, token, origin } = specification.parse(JSON.parse(raw));
    const matches = pinnedDirectory(directory);
    const selected = registry.workspaces.filter(workspace => matches(workspace.path));
    const [workspace] = selected;
    if (selected.length !== 1 || !workspace.id || workspace.baseUrl || workspace.workspaceType !== "local") throw new Error();
    const workspaceId = workspace.id;
    return {
      applies(id: string, path: string) {
        if (id !== workspaceId || !matches(path)) return false;
        const current = registry.workspaces.filter(item => matches(item.path) || item.id === id);
        return current.length === 1 && current[0].id === workspaceId && current[0].workspaceType === "local" &&
          !current[0].baseUrl && matches(current[0].path);
      },
      config() {
        return { type: "remote", url: origin + "/mcp", headers: { Authorization: "Bearer " + token }, oauth: false, codemode: false };
      },
    };
  } catch {
    throw new Error("Invalid local module tool binding. Restart the reviewed preview.");
  }
}

export function previewMcpMap(
  runtime: Record<string, unknown>, preview: ReturnType<typeof takePreviewMcp>, workspaceId: string, directory: string,
) {
  if (!preview) return runtime;
  const scoped = { ...runtime };
  delete scoped[PREVIEW_MCP_NAME];
  if (preview.applies(workspaceId, directory)) scoped[PREVIEW_MCP_NAME] = preview.config();
  return scoped;
}

export function previewMcpUnavailable() {
  return new ApiError(503, "module_tools_not_ready", "The reviewed module tools are not ready. Check access and restart the local preview.");
}

const inventory = z.object({ data: z.array(z.object({ name: z.string(), status: z.object({ status: z.string() }) })) });
const ready = z.object({ output: z.object({ ready: z.literal(true) }) });
const loading = z.object({ type: z.literal("rpc.unavailable") });

export async function waitForPreviewMcp(active: Pick<ManagedOpencodeV2Server, "fetchJson">, directory: string) {
  const deadline = Date.now() + 15_000;
  try {
    for (;;) {
      const result = await active.fetchJson("/api/mcp", { directory, timeoutMs: 5_000 });
      if (result.status !== 200) throw previewMcpUnavailable();
      const status = inventory.parse(result.json).data.find(entry => entry.name === PREVIEW_MCP_NAME)?.status.status;
      if (status === "connected") break;
      if (Date.now() >= deadline || status === "failed" || status === "disabled" || status === "needs_auth") throw previewMcpUnavailable();
      await delay(100);
    }
    for (;;) {
      const result = await active.fetchJson("/api/rpc/" + MCP_READINESS_RPC_ID + "/waitForTools", {
        method: "POST", directory, body: { input: { server: PREVIEW_MCP_NAME } }, timeoutMs: 15_000,
      });
      if (result.status === 200 && ready.safeParse(result.json).success) return;
      if (result.status !== 400 || !loading.safeParse(result.json).success || Date.now() >= deadline) throw previewMcpUnavailable();
      await delay(100);
    }
  } catch {
    throw previewMcpUnavailable();
  }
}
