import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { buildOpenWorkV2Instructions, OPENWORK_V2_INSTRUCTION_KEY } from "../src/opencode-v2-instructions.js";
import { serve } from "../src/serve-node.js";
import { proxyOpencodeV2Request } from "../src/server.js";
import type { ServerConfig, WorkspaceInfo } from "../src/types.js";

const link = "[Friendly title](reports/short-title.md)";
const oldPathRule = "give its exact workspace-relative path in your final reply";

test("flagged instructions replace only the file guidance", () => {
  const off = buildOpenWorkV2Instructions(true, "Answer in French.", false);
  const on = buildOpenWorkV2Instructions(true, "Answer in French.", true);
  assert.equal(off, buildOpenWorkV2Instructions(true, "Answer in French."));
  assert.ok(off.includes(oldPathRule));
  assert.ok(!off.includes(link));
  assert.ok(!on.includes(oldPathRule));
  for (const rule of [
    "substantial report, plan or brief", "real Markdown (.md) file", "clear H1 heading",
    "Keep short answers in chat", "honor explicit format and path requests", "work in the requested live app",
    "editable PowerPoint (.pptx)", "Don't recite a bare path", link,
  ]) assert.ok(on.includes(rule), `missing instruction: ${rule}`);
  const omitFileGuidance = (prompt: string) => prompt.replace(/## Files\n\n[\s\S]*?(?=## Artifacts)/, "");
  assert.equal(omitFileGuidance(on), omitFileGuidance(off));
});

test("the V2 proxy refreshes the instruction entry with the active organization's flag", async t => {
  const directory = await mkdtemp(join(tmpdir(), "office-prompt-"));
  const previousDb = process.env.OPENWORK_RUNTIME_DB;
  process.env.OPENWORK_RUNTIME_DB = join(directory, "runtime.sqlite");
  t.after(async () => {
    if (previousDb === undefined) delete process.env.OPENWORK_RUNTIME_DB;
    else process.env.OPENWORK_RUNTIME_DB = previousDb;
    await rm(directory, { recursive: true, force: true });
  });
  const workspace: WorkspaceInfo = { id: "ws_fixture", name: "Workspace", path: directory, preset: "starter", workspaceType: "local" };
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath: join(directory, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [workspace], authorizedRoots: [directory], readOnly: false,
    startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const den = await serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname !== "/v1/org") return Response.json({});
    return Response.json({ features: { officeVisualReview: request.headers.get("x-openwork-org-id") === "org_enabled" } });
  } });
  t.after(() => den.stop());
  let instructions: string | undefined;
  const session = "/api/session/ses_fixture";
  const instructionEntry = `/api/experimental/session/ses_fixture/instructions/entries/${OPENWORK_V2_INSTRUCTION_KEY}`;
  const engine = await serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === session) return Response.json({ data: { id: "ses_fixture", location: { directory } } });
    if (pathname === `${session}/message` || pathname === "/api/mcp") return Response.json({ data: [] });
    if (pathname === instructionEntry && request.method === "PUT") {
      instructions = (await request.json()).value;
      return new Response(null, { status: 204 });
    }
    if (pathname === `${session}/prompt` && request.method === "POST") return Response.json({ instructions });
    return new Response(null, { status: 404 });
  } });
  t.after(() => engine.stop());
  const policy = managedDesktopPolicy(config);
  const connection = { url: `http://127.0.0.1:${engine.port}`, username: "opencode", password: "fixture-engine" };
  const proxyPath = `/opencode2${session}/prompt`;
  const url = new URL(`http://openwork.test/workspace/${workspace.id}${proxyPath}`);
  for (const orgId of ["org_disabled", "org_enabled", "org_disabled"]) {
    await policy.setSession({ baseUrl: `http://127.0.0.1:${den.port}`, orgId, token: "fixture-den" });
    instructions = undefined;
    const response = await proxyOpencodeV2Request({
      actor: { type: "host", scope: "owner" }, config, workspace, url, proxyPath, connection,
      request: new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "Prepare a report." }) }),
    });
    assert.equal(response.status, 200);
    const { instructions: sent } = await response.json();
    assert.equal(sent.includes(link), orgId === "org_enabled");
    assert.equal(sent.includes(oldPathRule), orgId !== "org_enabled");
  }
  await policy.current();
});
