import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "../src/errors.js";
import { OpenWorkExtensionsPreview } from "../src/opencode-plugins/openwork-extensions-preview.js";
import { projectChatIds, projectInstructionsSection } from "../src/opencode-plugins/project-instructions.js";
import { PROJECT_INSTRUCTIONS_MAX_LENGTH } from "../src/project-instructions.js";
import { matchRoute, type Route } from "../src/routes/registry.js";
import { registerSessionGroupRoutes } from "../src/routes/session-groups.js";
import type { ServerConfig } from "../src/types.js";
import { closeWorkspaceKvStoreForTests } from "../src/workspace-kv-store.js";

let directory: string;
let config: ServerConfig;
let routes: Route[];
const previousDb = process.env.OPENWORK_RUNTIME_DB;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "project-instructions-"));
  process.env.OPENWORK_RUNTIME_DB = join(directory, "runtime.sqlite");
  const workspace = (id: string) => ({ id, name: id, path: directory, preset: "starter", workspaceType: "local" as const });
  config = { configPath: join(directory, "server.json"), workspaces: [workspace("folder"), workspace("home")], readOnly: false } as unknown as ServerConfig;
  routes = [];
  registerSessionGroupRoutes({
    routes, config,
    jsonResponse: (data, status = 200) => Response.json(data, { status }),
    readJsonBody: async (request) => await request.json() as Record<string, unknown>,
    ensureWritable: () => {}, requireClientScope: () => {},
    resolveWorkspace: async (current, id) => current.workspaces.find((item) => item.id === id)!,
    resolveWorkspaceWithoutBootstrap: async (current, id) => current.workspaces.find((item) => item.id === id)!,
  });
});
afterEach(async () => {
  await closeWorkspaceKvStoreForTests(config);
  if (previousDb === undefined) delete process.env.OPENWORK_RUNTIME_DB;
  else process.env.OPENWORK_RUNTIME_DB = previousDb;
  await rm(directory, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown): Promise<any> {
  const url = new URL(path, "http://openwork.test");
  const route = matchRoute(routes, method, url.pathname);
  if (!route) throw new Error(`no route for ${method} ${path}`);
  const request = new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return (await route.handler({ request, url, params: route.params, config } as never)).json();
}
const instructions = (group: string) => `/workspace/home/session-groups/${group}/instructions`;
const forChats = async (...sessionIds: string[]) => (await call("POST", "/experimental/project-instructions", { sessionIds })).instructions;
const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error instanceof ApiError ? [error.status, error.code] : error);

async function project(id: string, ...chats: string[]) {
  await call("POST", "/workspace/home/session-groups", { id, label: id });
  for (const chat of chats) await call("PATCH", `/workspace/home/session-groups/assignments/${chat}`, { groupId: id });
}

test("each project keeps its own instructions, and a chat follows the project it is in", async () => {
  await project("launch", "ses_a");
  await project("research", "ses_b");
  expect(await call("GET", instructions("launch"))).toEqual({ content: "", updatedAt: null });
  const saved = await call("PUT", instructions("launch"), { content: "Write in French.", baseUpdatedAt: null });
  await call("PUT", instructions("research"), { content: "Cite sources.", baseUpdatedAt: null });
  expect(await call("GET", instructions("launch"))).toEqual({ content: "Write in French.", updatedAt: saved.updatedAt });
  expect(await forChats("ses_a")).toBe("Write in French.");
  expect(await forChats("ses_b")).toBe("Cite sources.");
  expect(await forChats("ses_unfiled")).toBeNull();
  expect(await forChats("ses_side", "ses_a")).toBe("Write in French.");
  await call("PATCH", "/workspace/home/session-groups/assignments/ses_a", { groupId: "research" });
  expect(await forChats("ses_a")).toBe("Cite sources.");
  await call("PATCH", "/workspace/home/session-groups/assignments/ses_a", {});
  expect(await forChats("ses_a")).toBeNull();
});

test("renaming, reordering and importing projects keep their instructions, and deleting one removes them", async () => {
  await project("launch", "ses_a");
  await project("research", "ses_b");
  await call("PUT", instructions("launch"), { content: "Write in French.", baseUpdatedAt: null });
  await call("PATCH", "/workspace/home/session-groups/launch", { label: "Launch plan" });
  await call("PATCH", "/workspace/home/session-groups/reorder", { groupIds: ["research", "launch"] });
  const { state } = await call("GET", "/workspace/home/session-groups");
  expect(JSON.stringify(state)).not.toContain("French");
  await call("PUT", "/workspace/home/session-groups", { state });
  expect(await forChats("ses_a")).toBe("Write in French.");
  await call("DELETE", "/workspace/home/session-groups/launch?destinationGroupId=research");
  expect(await forChats("ses_a")).toBeNull();
  await call("POST", "/workspace/home/session-groups", { id: "launch", label: "Launch again" });
  expect(await call("GET", instructions("launch"))).toEqual({ content: "", updatedAt: null });
});

test("a save never replaces a newer copy, and simultaneous saves to two projects both land", async () => {
  await project("launch", "ses_a");
  await project("research", "ses_b");
  const [first] = await Promise.all([
    call("PUT", instructions("launch"), { content: "One", baseUpdatedAt: null }),
    call("PUT", instructions("research"), { content: "Two", baseUpdatedAt: null }),
  ]);
  expect([await forChats("ses_a"), await forChats("ses_b")]).toEqual(["One", "Two"]);
  const second = await call("PUT", instructions("launch"), { content: "Newer", baseUpdatedAt: first.updatedAt });
  expect(second.updatedAt).toBeGreaterThan(first.updatedAt);
  expect(await failure(call("PUT", instructions("launch"), { content: "Stale", baseUpdatedAt: first.updatedAt }))).toEqual([409, "conflict"]);
  expect(await forChats("ses_a")).toBe("Newer");
  expect(await call("PUT", instructions("launch"), { content: "  ", baseUpdatedAt: second.updatedAt })).toEqual({ content: "", updatedAt: null });
  expect(await forChats("ses_a")).toBeNull();
});

test("unknown projects and oversized instructions are refused", async () => {
  await project("launch");
  expect(await failure(call("GET", instructions("gone")))).toEqual([404, "session_group_not_found"]);
  expect(await failure(call("PUT", instructions("gone"), { content: "x", baseUpdatedAt: null }))).toEqual([404, "session_group_not_found"]);
  expect(await failure(call("PUT", instructions("launch"), { content: "x" }))).toEqual([400, "invalid_payload"]);
  const long = "x".repeat(PROJECT_INSTRUCTIONS_MAX_LENGTH + 1);
  expect(await failure(call("PUT", instructions("launch"), { content: long, baseUpdatedAt: null }))).toEqual([413, "instructions_too_long"]);
  expect(await failure(call("POST", "/experimental/project-instructions", { sessionIds: [] }))).toEqual([400, "invalid_payload"]);
});

test("a sub-agent uses its main chat's project, and a side chat follows its main chat until it is moved out", async () => {
  const side = (owned: boolean) => ({ metadata: { openworkSessionLink: { kind: "side", parentID: "main", ...(owned ? { owned: true } : {}) } } });
  const chats: Record<string, unknown> = {
    main: {}, worker: { parentID: "main" }, nested: { parentID: "worker" },
    side: side(true), helper: { parentID: "side", ...side(true) }, moved: side(false),
    fork: { ...side(true), fork: { sessionID: "side" } },
    started: { metadata: { openworkSessionLink: { kind: "sub", parentID: "main" } } },
    looped: { parentID: "looped" },
  };
  const read = async (id: string) => { if (!(id in chats)) throw new Error("not found"); return chats[id]; };
  const ids = (id: string) => projectChatIds(id, read);
  expect(await ids("main")).toEqual(["main"]);
  expect(await ids("nested")).toEqual(["main"]);
  expect(await ids("side")).toEqual(["side", "main"]);
  expect(await ids("helper")).toEqual(["side", "main"]);
  for (const id of ["moved", "fork", "started", "missing", "looped"]) expect(await ids(id)).toEqual([id]);
});

test("a chat still runs when its project can't be read", async () => {
  const read = async () => ({});
  expect(await projectInstructionsSection("ses_a", read, async () => ({ instructions: " Be brief. " }))).toBe("## Project instructions\n\nBe brief.");
  for (const reply of [null, {}, { instructions: null }, { instructions: "  " }]) {
    expect(await projectInstructionsSection("ses_a", read, async () => reply)).toBeNull();
  }
  expect(await projectInstructionsSection("ses_a", read, async () => { throw new Error("offline"); })).toBeNull();
});

test("the older engine gets a project's instructions too, for its chats and their sub-agents", async () => {
  await project("launch", "ses_a");
  await call("PUT", instructions("launch"), { content: "Write in French.", baseUpdatedAt: null });
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const reply = request.url === "/experimental/project-instructions" ? await call("POST", request.url, JSON.parse(body)) : {};
    response.setHeader("content-type", "application/json").end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  vi.stubEnv("OPENWORK_SERVER_URL", `http://127.0.0.1:${port}`);
  vi.stubEnv("OPENWORK_SERVER_TOKEN", "test-token");
  try {
    const chats: Record<string, unknown> = { ses_a: {}, ses_b: {}, worker: { parentID: "ses_a" } };
    const session = { get: async (input: { path: { id: string } }) => ({ data: chats[input.path.id] }) };
    const hooks = await OpenWorkExtensionsPreview({ client: { session } } as never);
    const system = async (sessionID?: string) => {
      const output = { system: [] as string[] };
      await hooks["experimental.chat.system.transform"](sessionID ? { sessionID } : undefined, output);
      return output.system.join("\n");
    };
    expect(await system("ses_a")).toContain("## Project instructions\n\nWrite in French.");
    expect(await system("worker")).toContain("Write in French.");
    expect(await system("ses_b")).not.toContain("Project instructions");
    expect(await system()).not.toContain("Project instructions");
  } finally {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
