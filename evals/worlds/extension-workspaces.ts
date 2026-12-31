import { execFile } from "node:child_process";
import { readFile, realpath, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import type { Seed } from "@openwork/env";
import { z } from "zod";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";

const context = z.object({ currentMember: z.object({ id: z.string() }) });
const snapshot = z.object({
  revision: z.number(),
  snapshot: z.object({ rows: z.array(z.object({ id: z.string(), revision: z.number(), data: z.object({ text: z.string() }), by: z.string() })) }),
});

async function build(seed: Seed) {
  const cwd = resolve(import.meta.dirname, "../..");
  const out = seed.tmpPath("meeting-release") + ".json";
  async function cli(...args: string[]) {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "packages/cli/bin/openwork.mjs", "extensions", ...args, "--json",
    ], { cwd });
    return z.object({ digest: z.string() }).parse(JSON.parse(stdout)).digest;
  }
  const digest = await cli("build", "examples/modules/meetings", "--out", out);
  try {
    if (digest !== await cli("review", await realpath(out))) throw new Error("Meeting release changed during review.");
    const release: unknown = JSON.parse(await readFile(out, "utf8"));
    return { release, digest };
  } finally {
    await unlink(out);
  }
}

export async function extensionWorkspaces(seed: Seed) {
  if (process.env.OPENWORK_EVAL_DEN_API_URL?.trim()) throw new Error("This proof requires a disposable Den.");
  const { release, digest } = await build(seed);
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
  const revised = "The team picked the green cover.";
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
  const { app, workspace } = await signedInAppWeb(seed, {
    den, webPort, as: "editor", name: "extension-workspaces", workspacePath: seed.tmpPath("editor"),
    engine: "v2", headless: true, env: { OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
    mocks: { agent: seed.mock({ isolatedProcessEnv: true }) },
  });
  return {
    app, initial, revised, home: app.webUrl + "/workspace/" + encodeURIComponent(workspace.workspaceId) + "/session",
    revise: async () => {
      const note = (await read()).snapshot.rows.find(row => row.id === noteId);
      if (!note) throw new Error("The shared note is missing.");
      await owner({ op: "put", collection: "notes", expected: note.revision, id: noteId, data: { text: revised } });
    },
    share: async () => owner({ op: "share", role: "editor", email: editor.email, revision: (await read()).revision }),
    restrict: async () => owner({
      op: "grant", email: editor.email, resources: [{ path: ["data", "notes", noteId], access: "viewer" }],
      revision: (await read()).revision,
    }),
    revoke: async () => owner({ op: "revoke", memberId: editorId, revision: (await read()).revision }),
    editorNotes: async () => (await read()).snapshot.rows.filter(row => row.by === editorId).map(row => row.data.text),
  };
}
