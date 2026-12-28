import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { apply, catalog, folders, inspect, points, preview, repository } from "../../../scripts/extension-source.mjs";
import { sourceServer } from "../scripts/extension-source-mcp.mjs";

function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), "source-kit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(repository, "extensions/recipes"), join(root, "extensions/recipes"), { recursive: true });
  writeFileSync(join(root, "extensions/installed.json"), "[]\n");
  for (const folder of Object.values(folders)) {
    mkdirSync(join(root, folder), { recursive: true });
    cpSync(join(repository, folder, "kit.ts"), join(root, folder, "kit.ts"));
    writeFileSync(join(root, folder, "installed.ts"), 'import { compose } from "./kit.js";\n\nexport default compose([]);\n');
  }
  const run = request => apply(request, preview(request, root).review, root);
  return { root, run };
}

test("a multi-host recipe changes both import lists and can be disabled without destroying edits", t => {
  const { root, run } = checkout(t);
  const id = "text-only";
  const request = { id, revision: 1 };
  const plan = preview(request, root);
  assert.equal(plan.diffs.length, 5);
  assert.equal(catalog(root).installed.length, 0);
  assert.throws(() => apply(request, "wrong", root), /preview/);
  run(request);
  assert.throws(() => preview({ id: "direct-picker", revision: 1 }, root), /Disable/);
  const file = join(root, folders.server, "mod-text-only.ts");
  const edited = inspect({ id }, root).server.replace('"deny"', '"ask"');
  const disable = { id, enabled: false };
  const stale = preview(disable, root);
  writeFileSync(file, edited);
  assert.throws(() => apply(disable, stale.review, root), /preview/);
  run(disable);
  for (const host of ["desktop", "server"]) {
    assert.doesNotMatch(readFileSync(join(root, folders[host], "installed.ts"), "utf8"), /mod-text-only/);
  }
  run({ id, enabled: true });
  assert.equal(inspect({ id }, root).server, edited);
  assert.equal(catalog(root).installed[0].modified, true);
});

test("one source review pairs desktop recording with the same server and Gateway quote", t => {
  const { root, run } = checkout(t);
  const id = "short-audio";
  const request = { id, revision: 1 };
  const selection = () => points({ query: id }, root).points;
  assert.deepEqual(selection().map(p => p.id), ["desktop.dictation", "models.transcribe", "gateway.transcription"]);
  const { review } = preview(request, root);
  const receipt = apply(request, review, root);
  assert.deepEqual(receipt.rebuild, ["desktop", "server", "gateway"]);
  assert.ok(selection().every(p => p.installed[0].enabled));
  const source = inspect({ id }, root);
  const edited = { id, source: { ...source, server: source.server.replace("20_000", "10_000") } };
  const stale = preview(edited, root);
  edited.source.gateway = source.gateway.replace("20_000", "10_000");
  assert.throws(() => apply(edited, stale.review, root), /preview/);
  run(edited);
  run({ id, enabled: false });
  assert.ok(selection().every(p => !p.installed[0].enabled));
  assert.deepEqual(inspect({ id }, root), edited.source);
});

test("upgrading and rolling back preserve local edits; conflicts cannot be applied", t => {
  const { root, run } = checkout(t);
  const id = "reading-time";
  const server = () => inspect({ id }, root).server;
  run({ id, revision: 1 });
  const edited = server().replace("= 200", "= 270");
  run({ id, source: { server: edited } });
  run({ id, revision: 2 });
  assert.match(server(), /= 270/);
  assert.match(server(), /true, words, minutes/);
  run({ id, revision: 1 });
  assert.equal(server(), edited);
  run({ id, source: { server: edited.replace("true, minutes", "true, count: words, minutes") } });
  const before = server();
  const change = { id, revision: 2 };
  const plan = preview(change, root);
  assert.deepEqual(plan.conflicts, ["server"]);
  assert.match(plan.source.server, /<<<<<<< local/);
  assert.equal(plan.review, null);
  assert.throws(() => apply(change, null, root), /preview/);
  assert.equal(server(), before);
  assert.equal(catalog(root).installed[0].revision, 1);
});

test("source paths, pinned bases and hand-edited import lists cannot be silently replaced", t => {
  const { root, run } = checkout(t);
  for (const id of ["../other", "A", "__proto__", "kit", "x/y", "x\\y"]) {
    assert.throws(() => preview({ id, source: { server: "x" } }, root));
  }
  assert.throws(() => preview({ id: "test", source: { admin: "x" } }, root));
  run({ id: "reading-time", revision: 1 });
  writeFileSync(join(root, "extensions/recipes/reading-time/1/server.ts.txt"), "changed");
  assert.throws(() => preview({ id: "reading-time", revision: 2 }, root), /pinned/);
  const file = join(root, folders.server, "installed.ts");
  writeFileSync(file, "unmanaged");
  assert.throws(() => run({ id: "text-only", revision: 1 }), /Unmanaged/);
  assert.equal(readFileSync(file, "utf8"), "unmanaged");
  const gateway = join(root, folders.gateway);
  renameSync(gateway, `${gateway}-original`);
  symlinkSync(`${gateway}-original`, gateway, "junction");
  assert.throws(() => run({ id: "no-retry", revision: 1 }), /unsafe/);
});

async function connect(t, root, approval) {
  const server = sourceServer({ root, approval });
  const client = new Client({ name: "author", version: "1" });
  const [caller, host] = InMemoryTransport.createLinkedPair();
  await server.connect(host);
  await client.connect(caller);
  t.after(async () => { await client.close(); await server.close(); });
  return client;
}

test("an author proposes a module, a scoped writer installs exactly that change, a fresh reader sees it", async t => {
  const { root } = checkout(t);
  const reader = await connect(t, root);
  assert.deepEqual((await reader.listTools()).tools.map(tool => tool.name), ["extension_points", "extension_list", "extension_read", "extension_preview"]);
  const source = { server: inspect({ id: "reading-time", revision: 2 }, root).server.replaceAll("reading-time", "my-counter") };
  const input = { id: "my-counter", source };
  const plan = await reader.callTool({ name: "extension_preview", arguments: input });
  const { review } = JSON.parse(plan.content[0].text);
  assert.match(review, /^[a-f0-9]{64}$/);
  const writer = await connect(t, root, review);
  const write = args => writer.callTool({ name: "extension_apply", arguments: args });
  assert.ok((await write({ ...input, source: { server: "other" } })).isError);
  assert.equal(catalog(root).installed.length, 0);
  assert.deepEqual(JSON.parse((await write(input)).content[0].text).rebuild, ["server"]);
  assert.ok((await write(input)).isError);
  const fresh = await connect(t, root);
  const reply = await fresh.callTool({ name: "extension_read", arguments: { id: input.id } });
  assert.deepEqual(JSON.parse(reply.content[0].text), source);
});

test("discover both sides of a recipe over MCP and follow edits without executing source", async t => {
  const { root, run } = checkout(t);
  const client = await connect(t, root);
  const find = async args => {
    const reply = await client.callTool({ name: "extension_points", arguments: args });
    assert.ok(!reply.isError);
    return JSON.parse(reply.content[0].text);
  };
  const { points: pair, unresolved } = await find({ query: "TEXT-ONLY" });
  assert.deepEqual(unresolved, []);
  assert.deepEqual(pair.map(entry => [entry.host, entry.id]), [
    ["desktop", "desktop.view"], ["desktop", "desktop.permission"], ["server", "attachments.add"],
  ]);
  assert.deepEqual(pair[1].examples, [{ id: "text-only", revision: 2 }]);
  assert.deepEqual((await find({ host: "gateway", kind: "policy", query: "retry" })).points[0].examples, [{ id: "no-retry", revision: 1 }]);
  assert.deepEqual((await find({ host: "gateway", kind: "policy", query: "provider-only" })).points.map(p => p.id), ["gateway.managedAdmission"]);
  assert.deepEqual((await find({ host: "gateway", kind: "policy", query: "stable-models" })).points.map(p => p.id), ["gateway.modelAccess"]);
  const localSmart = async () => (await find({ host: "gateway", kind: "provider", query: "local-smart" })).points;
  assert.deepEqual((await localSmart()).map(p => p.id), ["gateway.smartSelector"]);
  run({ id: "local-smart", revision: 1 });
  assert.equal((await localSmart())[0].installed[0].enabled, true);
  run({ id: "local-smart", enabled: false });
  assert.equal((await localSmart())[0].installed[0].enabled, false);
  const studio = { id: "studio-hours", revision: 1 };
  const pairForStudio = async () => (await find({ query: studio.id })).points;
  assert.deepEqual((await pairForStudio()).map(p => p.id), ["desktop.command", "desktop.globalShortcut", "server.extensionAction"]);
  run(studio);
  assert.deepEqual((await pairForStudio()).map(p => p.installed[0]?.enabled), [true, undefined, true]);
  run({ ...studio, revision: 2 });
  assert.deepEqual((await pairForStudio()).map(p => p.installed[0].enabled), [true, true, true]);
  run({ id: studio.id, enabled: false });
  assert.deepEqual((await pairForStudio()).map(p => p.installed[0].enabled), [false, false, false]);
  assert.deepEqual((await find({ query: "review-edits" })).points.map(p => p.id), ["server.approval"]);
  const env = "sealed-environment";
  const bindings = async () => (await find({ query: env })).points;
  assert.deepEqual((await bindings()).map(p => p.id), ["desktop.settings", "server.request"]);
  run({ id: env, revision: 1 });
  assert.deepEqual((await bindings()).map(p => p.installed[0].enabled), [true, true]);
  run({ id: env, enabled: false });
  assert.deepEqual((await bindings()).map(p => p.installed[0].enabled), [false, false]);
  const id = "local-control";
  const desktop = `throw new Error("must not execute");\n${inspect({ id: "text-only", revision: 1 }, root).desktop.replace("text-only", id)}`;
  run({ id, source: { desktop } });
  assert.deepEqual((await find({ query: id })).points[0].installed, [{ id, enabled: true, modified: false }]);
  run({ id, enabled: false });
  assert.equal((await find({ query: id })).points[0].installed[0].enabled, false);
  run({ id, source: { desktop: "export default composeElsewhere();" } });
  const unknown = await find({ host: "desktop" });
  assert.equal(unknown.unresolved[0].id, id);
  assert.equal(unknown.points.some(point => point.installed.some(item => item.id === id)), false);
});

test("upgrading text-only binds input restrictions in addition to the view and server rule", t => {
  const { root, run } = checkout(t);
  const id = "text-only";
  const active = () => points({ query: id }, root).points.filter(point => point.installed.some(item => item.enabled)).map(p => p.id);
  run({ id, revision: 1 });
  assert.deepEqual(active(), ["desktop.view", "attachments.add"]);
  run({ id, revision: 2 });
  assert.deepEqual(active(), ["desktop.view", "desktop.permission", "attachments.add"]);
  run({ id, enabled: false });
  assert.deepEqual(active(), []);
});

test("inspection uses the checkout's literal kit and refuses ambiguous, invalid or linked declarations", t => {
  const { root } = checkout(t);
  const file = join(root, folders.server, "kit.ts");
  const inspectServer = () => points({ host: "server" }, root);
  writeFileSync(file, `const kit = createExtensionKit({ "example.service": "service" });`);
  assert.deepEqual(inspectServer().points.map(p => p.id), ["example.service"]);
  assert.ok(inspectServer().unresolved.some(row => row.id === "text-only"));
  for (const keys of [`...other`, `"one": "view", "one": "policy"`, `"one": value`, `"one": "arbitrary"`]) {
    writeFileSync(file, `const kit = createExtensionKit({${keys}});`);
    assert.throws(inspectServer, /unique literal/);
  }
  rmSync(file);
  symlinkSync(join(repository, folders.server, "kit.ts"), file);
  assert.throws(inspectServer, /Unsafe/);
});
