import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Seed } from "@openwork/env";
import { z } from "zod";
import { startProviderWitnessProxy } from "./selected-skills.ts";
import { configureProvider } from "./chat.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";

const context = z.object({ currentMember: z.object({ id: z.string() }) });
const snapshot = z.object({
  revision: z.number(),
  snapshot: z.object({ rows: z.array(z.object({ data: z.object({ text: z.string() }), by: z.string() })) }),
});

export async function buildWorkspaceExample(seed: Seed, project = "examples/modules/meetings") {
  const cwd = resolve(import.meta.dirname, "../..");
  const out = seed.tmpPath("workspace-release") + ".json";
  async function cli(...args: string[]) {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "packages/cli/bin/openwork.mjs", "extensions", ...args, "--json",
    ], { cwd });
    return z.object({ digest: z.string() }).parse(JSON.parse(stdout)).digest;
  }
  const digest = await cli("build", project, "--out", out);
  try {
    if (digest !== await cli("review", await realpath(out))) throw new Error("Workspace release changed during review.");
    const release: unknown = JSON.parse(await readFile(out, "utf8"));
    return { release, digest };
  } finally {
    await unlink(out);
  }
}

export async function extensionStarter(seed: Seed) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("This proof requires a disposable Den.");
  const project = await mkdtemp(seed.tmpPath("project") + "-");
  const starter = join(project, "Shared notes");
  const cwd = resolve(import.meta.dirname, "../..");
  async function fromTemplate() {
    try {
      await promisify(execFile)(process.execPath, [
        "packages/cli/bin/openwork.mjs", "extensions", "init", starter, "--json",
      ], { cwd });
      return await buildWorkspaceExample(seed, await realpath(starter));
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  }
  const { release, digest } = await fromTemplate();
  const { den, webPort } = await denForAppWeb(seed, {
    web: false, env: { DEN_DEPLOYMENT: "cloud" }, org: { name: "Book club", members: { reviewer: { name: "Reader" } } },
  });
  const reader = den.members.reviewer;
  if (!reader) throw new Error("The test reader is missing.");
  const organizationId = await enableOrganizationCapabilities(seed, den.admin, { openworkModules: true });
  const memberId = context.parse((await seed.api(den.admin, "/v1/org")).body).currentMember.id;
  const reviewer = context.parse((await seed.api(reader, "/v1/org")).body).currentMember.id;
  const base = "/v1/org/extensions";
  const result = await seed.api(den.admin, base, {
    method: "PUT", body: JSON.stringify({
      organizationId, id: "shared-notes", expectedRevision: 0, approvedDigest: digest, release,
      audience: { mode: "members", members: [memberId, reviewer] },
    }),
  });
  if (!result.response.ok) throw new Error("Install Shared notes returned HTTP " + result.response.status);
  const workspaceId = crypto.randomUUID();
  const endpoint = base + "/shared-notes/1/" + digest + "/workspaces";
  async function send(operation: { op: string } & Record<string, unknown>) {
    const result = await seed.api(den.admin, endpoint + (operation.op === "sync" ? "/read" : ""), {
      method: "POST", body: JSON.stringify({ memberId, operation: { workspaceId, ...operation } }),
    });
    if (!result.response.ok) throw new Error("Notebook operation returned HTTP " + result.response.status);
    return result.body;
  }
  const stored = async () => z.object({ snapshot: z.object({
    rows: z.array(z.object({ data: z.record(z.string(), z.unknown()) })),
  }) }).parse(await send({ op: "sync", present: false })).snapshot.rows.map(row => row.data);
  const legacy = { previous: "Archived title" };
  await send({ op: "create", name: "Reading list" });
  await send({ op: "put", id: crypto.randomUUID(), collection: "notes", data: legacy, expected: 0 });
  const previous = z.object({ revision: z.number() }).parse(await send({
    op: "put", id: crypto.randomUUID(), collection: "notes", data: { text: "Read the preface" }, expected: 0,
  }));
  await send({ op: "share", revision: previous.revision, email: reader.email, role: "viewer" });
  const token = crypto.randomUUID();
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, as: "admin", name: "shared-notes", workspacePath: seed.tmpPath("author"),
    engine: "v2", headless: true, env: { OPENWORK_HOST_TOKEN: token, VITE_OPENWORK_HOST_TOKEN: token },
  });
  const network = (offline: boolean) => app.client.send("Network.emulateNetworkConditions", {
    offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
  });
  return { app, stored, legacy, network, home: app.webUrl + "/workspace/" + encodeURIComponent(workspace.workspaceId) + "/session" };
}

export async function extensionWorkspaces(seed: Seed) {
  return signedInMeeting(seed, "editor");
}

export async function meetingOwner(seed: Seed) {
  return signedInMeeting(seed, "admin");
}

async function signedInMeeting(seed: Seed, as: "editor" | "admin") {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("This proof requires a disposable Den.");
  const { release, digest } = await buildWorkspaceExample(seed);
  const { den, webPort } = await denForAppWeb(seed, {
    web: false, env: { DEN_DEPLOYMENT: "cloud", DEN_DASHBOARDS_ENABLED: "true" },
    org: { name: "Design team", members: { editor: { name: "Note editor" } } },
  });
  const editor = den.members.editor;
  if (!editor) throw new Error("The test editor is missing.");
  const organizationId = await enableOrganizationCapabilities(seed, den.admin, { openworkModules: true });
  const ownerId = context.parse((await seed.api(den.admin, "/v1/org")).body).currentMember.id;
  const editorId = context.parse((await seed.api(editor, "/v1/org")).body).currentMember.id;
  const root = "/v1/org/extensions";
  const installation = await seed.api(den.admin, root, {
    method: "PUT", body: JSON.stringify({
      organizationId, expectedRevision: 0, id: "shared-meetings", approvedDigest: digest, release,
      audience: { mode: "members", members: [ownerId, editorId] },
    }),
  });
  if (!installation.response.ok) throw new Error("Install Meetings returned HTTP " + installation.response.status);
  const workspaceId = crypto.randomUUID();
  const initial = "The team picked the blue cover.";
  async function owner(operation: object) {
    const path = "op" in operation && operation.op === "sync" ? "/workspaces/read" : "/workspaces";
    const result = await seed.api(den.admin, root + "/shared-meetings/1/" + digest + path, {
      method: "POST", body: JSON.stringify({ memberId: ownerId, operation: { workspaceId, ...operation } }),
    });
    if (!result.response.ok) throw new Error("Meeting owner request returned HTTP " + result.response.status);
    return result.body;
  }
  const read = async () => snapshot.parse(await owner({ op: "sync", present: false }));
  await owner({ op: "create", name: "Design review" });
  const noteId = crypto.randomUUID();
  await owner({ op: "put", collection: "notes", expected: 0, id: noteId, data: { text: initial } });
  const hostToken = crypto.randomUUID();
  const question = "Which cover did we choose for the launch?";
  const agent = seed.mock({ isolatedProcessEnv: true, agentWorkloads: [
    { promptMarker: question, latestUserTurn: true, finalReply: "The blue cover.", steps: [] },
  ] });
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, as, name: "extension-workspaces", workspacePath: seed.tmpPath(as),
    engine: "v2", headless: true, env: { OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
    mocks: { agent },
  });
  if (!app.mocks.agent) throw new Error("The synthetic model did not start.");
  const witness = await startProviderWitnessProxy(app.mocks.agent.url);
  await configureProvider(seed, app, workspace.workspaceId, "notes", "fixture", {
    enabled_providers: ["notes"], model: "notes/fixture",
    provider: { notes: { name: "Notes fixture", npm: "@ai-sdk/openai-compatible",
      options: { baseURL: `http://127.0.0.1:${witness.port}/v1`, apiKey: "synthetic-notes-key" },
      models: { fixture: { name: "Notes model", tool_call: true, limit: { context: 128000, output: 8192 } } },
    } },
  }, "v2").catch(async (error: unknown) => { await witness.dispose(); throw error; });
  return {
    app, initial, question,
    modelInput: () => witness.providerRequests.map(request => JSON.stringify(request)).findLast(body => body.includes(question)) ?? "",
    [Symbol.asyncDispose]: witness.dispose,
    home: app.webUrl + "/workspace/" + encodeURIComponent(workspace.workspaceId) + "/session",
    shareForReview: async (email: string) => {
      const task = crypto.randomUUID();
      await owner({ op: "put", collection: "tasks", expected: 0, id: task,
        data: { text: "Send the proof", assignedTo: null, done: false } });
      await owner({ op: "put", collection: "notes", expected: 0, id: crypto.randomUUID(), data: { text: "Private follow-up" } });
      await owner({
        op: "inviteApp", email, expiresIn: "1d", revision: (await read()).revision, resources: [
          { path: ["data", "notes", noteId], access: ["read", "update"] },
          { path: ["data", "tasks", task], access: "viewer" },
        ],
      });
    },
    share: async () => owner({ op: "share", role: "editor", email: editor.email, revision: (await read()).revision }),
    hideNotesFromAssistant: async () => owner({
      op: "agentAccess", resources: [{ path: ["data", "notes"], access: "none" }], revision: (await read()).revision,
    }),
    restrict: async () => owner({
      op: "grant", email: editor.email, resources: [{ path: ["data", "notes", noteId], access: "viewer" }],
      revision: (await read()).revision,
    }),
    revoke: async () => owner({ op: "revoke", memberId: editorId, revision: (await read()).revision }),
    editorNotes: async () => (await read()).snapshot.rows.filter(row => row.by === editorId).map(row => row.data.text),
  };
}
