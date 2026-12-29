import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { connect } from "../../../packages/module-host/client.mjs";
import { localServices } from "../../../packages/module-host/dev/worker-client.mjs";
import { publish, review } from "../../../packages/module-host/source/build.mjs";
import { serveModuleTools } from "../src/module-tool-mcp.ts";

const deployment = fileURLToPath(new URL("../../../examples/modules/composition/handoff.json", import.meta.url));
const unavailable = /approved module tool is unavailable/;

test("MCP reads the member's saved Handoff through the delegated worker, audits the agent and honors revocation", async t => {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const temp = await mkdtemp(join(tmpdir(), "openwork-handoff-mcp-"));
  cleanup.defer(() => rm(temp, { recursive: true, force: true }));
  const source = await review(deployment);
  const directory = join(temp, "release");
  const home = join(temp, "home");
  const database = join(temp, "state.sqlite");
  await mkdir(home);
  await publish(source, source.digest, directory);
  let revoked = false;
  const verify = () => {
    if (revoked) throw new Error("Membership changed");
  };
  const localAccount = { userId: "user_test", organizationId: "org_test", installation: "dev-unit" };
  const host = await localServices({
    directory, digest: source.digest, database, localAccount, speech: false, inference: true,
    grants: ["handoff.readHandoff"],
  }, { verify, confirm: verify, current: verify, generate: () => assert.fail("No model access required.") }, home);
  cleanup.defer(host.close);

  const person = connect(host.binding.origin, host.binding.token);
  cleanup.defer(person.close);
  const { operations } = await person.discover();
  const action = name => operations.find(op => op.export === name).action;
  const id = "shift";
  const text = "The delivery color is teal.";
  const saved = await person.call(action("saveHandoff"), { id, text, revision: 0 });
  assert.deepEqual(saved, { text, member: localAccount.userId, revision: 1 });

  const { identity, token, grants } = host.agent;
  assert.notEqual(token, host.binding.token);
  assert.notEqual(identity.actor, localAccount.userId);
  assert.equal(identity.kind, "agent");
  const agent = connect(host.binding.origin, token);
  cleanup.defer(agent.close);
  const relay = await serveModuleTools({ client: agent, identity, grants });
  cleanup.defer(relay.close);
  assert.notEqual(relay.token, token);
  const client = new Client({ name: "local-test", version: "1" });
  cleanup.defer(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(relay.origin + "/mcp"), {
    requestInit: { headers: { Authorization: "Bearer " + relay.token } },
  }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ["handoff_readHandoff"]);
  assert.match(tools[0].description, /Use "current" as the ID/);
  assert.deepEqual(tools[0].inputSchema.required, ["id"]);
  assert.equal(tools[0].inputSchema.additionalProperties, false);
  const call = { name: tools[0].name, arguments: { id } };
  const result = await client.callTool(call);
  assert.deepEqual(JSON.parse(result.content[0].text), saved);
  await assert.rejects(client.callTool({ ...call, arguments: { id, member: "other" } }), unavailable);
  await assert.rejects(client.callTool({ name: "handoff_saveHandoff", arguments: { id, text: "changed", revision: 1 } }), unavailable);
  await assert.rejects(client.callTool({ name: "handoff_countWords", arguments: { text } }), unavailable);
  assert.deepEqual(await person.call(action("readHandoff"), { id }), saved);

  revoked = true;
  await assert.rejects(client.listTools(), unavailable);
  await assert.rejects(client.callTool(call), unavailable);
  const db = new DatabaseSync(database, { readOnly: true });
  cleanup.defer(() => db.close());
  const successful = db.prepare(
    "SELECT actor, member, org, app, operation FROM audit WHERE actor=? AND status='succeeded'",
  ).all(identity.actor);
  assert.deepEqual(successful.map(row => ({ ...row })), [{
    actor: identity.actor, member: localAccount.userId, org: localAccount.organizationId,
    app: localAccount.installation, operation: action("readHandoff"),
  }]);
});
