import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { agentPermissionEngineMcpDenial } from "../src/agent-permission-engine.js";
import { mapRuntimeMcpToV2, planWorkspaceMcpReconcile } from "../src/engine-v2-preview.js";
import { previewMcpMap, takePreviewMcp, waitForPreviewMcp } from "../src/module-dev-mcp.js";
import { MCP_READINESS_RPC_ID } from "../src/opencode-v2-mcp-readiness.js";
import type { OpencodeV2RequestInit } from "../src/managed-opencode-v2.js";

const token = "local-tool-fixture".padEnd(43, "z");
const origin = "http://127.0.0.1:45312";
const options = { VITE_OPENWORK_MODULES_DEV: "1", VITE_OPENWORK_MODULES_ACCOUNT: "current", OPENWORK_DEV_MODE: "1", OPENWORK_REMOTE_ACCESS: "0", OPENWORK_HOST: "127.0.0.1" };
const workspace = (path: string, id = "selected") => ({ id, path, workspaceType: "local" as const });
function environment(directory: string, overrides: Record<string, unknown> = {}): NodeJS.ProcessEnv {
  return { ...options, OPENWORK_DEV_MODULE_MCP: JSON.stringify({ directory, token, origin, ...overrides }) };
}

function setup(t: TestContext) {
  const parent = mkdtempSync(join(tmpdir(), "ow-module-tools-"));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const directory = join(parent, "workspace");
  const child = join(directory, "child");
  mkdirSync(child, { recursive: true });
  const other = join(parent, "other");
  mkdirSync(other);
  return { parent, directory, other, child, project: workspace(directory), env: environment(directory) };
}

function rejects(env: NodeJS.ProcessEnv, workspaces: Parameters<typeof takePreviewMcp>[1]["workspaces"]) {
  assert.throws(() => takePreviewMcp(env, { workspaces }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(String(error.stack), new RegExp(token));
    return true;
  });
  assert.equal(Object.hasOwn(env, "OPENWORK_DEV_MODULE_MCP"), false);
}

test("normal servers do not reserve modules and a local server consumes the binding exactly once", t => {
  const { project, env } = setup(t);
  const config = { modules: { type: "local", command: ["example"] } };
  assert.equal(takePreviewMcp({}, { workspaces: [project] }), undefined);
  assert.equal(previewMcpMap(config, undefined, project.id, project.path), config);
  const preview = takePreviewMcp(env, { workspaces: [project] });
  assert.ok(preview);
  assert.doesNotMatch(JSON.stringify(preview), new RegExp(token));
  assert.equal(Object.hasOwn(env, "OPENWORK_DEV_MODULE_MCP"), false);
  assert.equal(takePreviewMcp(env, { workspaces: [project] }), undefined);
});

test("a binding is rejected outside an explicitly local preview without exposing the credential", t => {
  const { env, project } = setup(t);
  for (const override of [
    { OPENWORK_DEV_MODE: undefined }, { OPENWORK_DEV_MODE: "0" },
    { VITE_OPENWORK_MODULES_DEV: undefined }, { VITE_OPENWORK_MODULES_ACCOUNT: undefined }, { VITE_OPENWORK_MODULES_ACCOUNT: "other" },
    { OPENWORK_HOST: "0.0.0.0" }, { OPENWORK_HOST: undefined }, { OPENWORK_HOST: "localhost" },
    { OPENWORK_REMOTE_ACCESS: "1" }, { OPENWORK_REMOTE_ACCESS: undefined },
    { OPENWORK_DEV_MODULE_MCP: "{" + token }, { OPENWORK_DEV_MODULE_MCP: "" },
  ]) rejects({ ...env, ...override }, [project]);
});

test("the MCP address is a bare IPv4 loopback origin, the key is exact and no extra config can be supplied", t => {
  const { directory, project } = setup(t);
  for (const address of [
    "https://127.0.0.1:1234", "http://localhost:1234", "http://127.0.0.1:80", "http://127.0.0.1:1023",
    "http://127.0.0.2:1234", "http://127.0.0.1.example:1234", "http://127.0.0.1:65536", "http://" + token + "@127.0.0.1:1234",
    origin + "/", origin + "/mcp", origin + "?foo=" + token, origin + "#test",
  ]) rejects(environment(directory, { origin: address }), [project]);
  for (const key of [undefined, token + "x", token.slice(1), token.slice(1) + "/", 1]) {
    rejects(environment(directory, { token: key }), [project]);
  }
  rejects(environment(directory, { headers: { Authorization: token } }), [project]);
});

test("pinning requires one unambiguous configured local workspace and an existing absolute directory", t => {
  const { directory, project, parent, child, env } = setup(t);
  const file = join(parent, "not-a-directory");
  writeFileSync(file, "");
  for (const path of [file, join(parent, "absent"), ".", "", "workspace"]) rejects(environment(path), [workspace(path)]);
  rejects({ ...env }, []);
  rejects({ ...env }, [workspace(child)]);
  rejects({ ...env }, [workspace(parent)]);
  rejects({ ...env }, [project, workspace(realpathSync(directory), "second")]);
  rejects({ ...env }, [{ ...project, baseUrl: "https://example.test" }]);
  rejects({ ...env }, [{ ...project, id: "" }]);
});

test("the managed server wins only in the selected workspace and its secret never reaches stored config", t => {
  const { directory, other, child, project, env } = setup(t);
  const preview = takePreviewMcp(env, { workspaces: [project, workspace(other, "other")] });
  const otherMcp = { type: "local", command: ["example"] };
  const stored = { modules: { type: "remote", url: "https://example.test" }, files: otherMcp };
  const original = structuredClone(stored);
  const current = previewMcpMap(stored, preview, project.id, realpathSync(directory));
  assert.equal(current.files, otherMcp);
  const expected = { type: "remote", url: origin + "/mcp", headers: { Authorization: "Bearer " + token }, oauth: false, codemode: false };
  assert.deepEqual(mapRuntimeMcpToV2(current.modules, "modules"), expected);
  for (const [id, path] of [["other", directory], [project.id, other], [project.id, child], ["other", other]]) {
    assert.deepEqual(previewMcpMap(stored, preview, id, path), { files: otherMcp });
  }
  assert.deepEqual(stored, original);
  assert.ok(!JSON.stringify(stored).includes(token));
});

test("a directory replaced at the same path or a project reassigned to a new id loses its binding", t => {
  const { directory, parent, env, project } = setup(t);
  const registry = { workspaces: [project] };
  const preview = takePreviewMcp(env, registry);
  assert.ok(preview);
  assert.ok(preview.applies("selected", directory));
  registry.workspaces = [];
  assert.ok(!preview.applies("selected", directory));
  registry.workspaces = [{ ...project }];
  assert.ok(preview.applies("selected", directory));
  registry.workspaces = [project, workspace(directory, "other")];
  assert.ok(!preview.applies("selected", directory));
  registry.workspaces = [project];
  project.id = "reassigned";
  assert.ok(!preview.applies("selected", directory));
  assert.ok(!preview.applies("reassigned", directory));
  project.id = "selected";
  renameSync(directory, join(parent, "original"));
  mkdirSync(directory);
  assert.ok(!preview.applies("selected", directory));
});

test("a retargeted directory symlink cannot inherit the preview", { skip: process.platform === "win32" }, t => {
  const { directory, parent, other, project } = setup(t);
  const alias = join(parent, "alias");
  symlinkSync(directory, alias);
  const preview = takePreviewMcp(environment(alias), { workspaces: [project] });
  assert.ok(preview);
  assert.ok(preview.applies(project.id, directory));
  rmSync(alias);
  symlinkSync(other, alias);
  assert.ok(!preview.applies(project.id, directory));
  assert.ok(!preview.applies(project.id, other));
});

test("the managed MCP goes through normal agent denial and sandbox-only removal", t => {
  const { directory, env, project } = setup(t);
  const preview = takePreviewMcp(env, { workspaces: [project] });
  const runtime = previewMcpMap({}, preview, project.id, directory);
  const config = mapRuntimeMcpToV2(runtime.modules, "modules");
  assert.ok(config);
  assert.ok(agentPermissionEngineMcpDenial([{ action: "mcp", resource: "*", effect: "deny", source: "Team" }], "modules", config, {}));
  const entry = { config, fingerprint: "revision" };
  const input = {
    configured: new Map([["modules", entry]]), applied: new Map<string, string>(), live: new Map<string, string>(),
    reconnect: new Set<string>(), backedOff: () => false,
  };
  assert.equal(planWorkspaceMcpReconcile({ ...input, hostPolicy: "allowed" }).register.length, 1);
  assert.equal(planWorkspaceMcpReconcile({ ...input, hostPolicy: "unavailable" }).register.length, 0);
  input.applied.set("modules", "revision");
  assert.deepEqual(planWorkspaceMcpReconcile({ ...input, hostPolicy: "sandbox_only" }).remove, ["modules"]);
});

test("registration waits for a connected server and retries only cold-start RPC unavailability before publishing", async () => {
  const paths: string[] = [];
  const directory = "/workspace";
  const engine = {
    async fetchJson(path: string, init?: OpencodeV2RequestInit) {
      paths.push(path);
      assert.equal(init?.directory, directory);
      if (path === "/api/mcp") {
        return { status: 200, json: { data: [
          { name: "other", status: { status: "connected" } },
          { name: "modules", status: { status: paths.length === 1 ? "connecting" : "connected" } },
        ] } };
      }
      assert.equal(init?.method, "POST");
      assert.deepEqual(init?.body, { input: { server: "modules" } });
      if (paths.length === 3) return { status: 400, json: { _tag: "RpcError", type: "rpc.unavailable" } };
      return { status: 200, json: { output: { ready: true } } };
    },
  };
  await waitForPreviewMcp(engine, directory);
  const rpc = "/api/rpc/" + MCP_READINESS_RPC_ID + "/waitForTools";
  assert.deepEqual(paths, ["/api/mcp", "/api/mcp", rpc, rpc]);
});

test("unavailable, failed and malformed engine replies never reveal credentials", async () => {
  for (const reply of ["failed", "disabled", "needs_auth", "failed-rpc", "invalid", "raw"]) {
    const engine = {
      async fetchJson(path: string) {
        if (reply === "raw") throw new Error(token);
        if (path !== "/api/mcp") return { status: 200, json: { output: { ready: false } } };
        if (reply === "invalid") return { status: 200, json: { data: token } };
        return { status: 200, json: { data: [
          { name: "modules", status: { status: reply === "failed-rpc" ? "connected" : reply } },
        ] } };
      },
    };
    await assert.rejects(waitForPreviewMcp(engine, "/workspace"), (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(!String(error.stack).includes(token));
      assert.equal(error.cause, undefined);
      assert.ok("code" in error && error.code === "module_tools_not_ready");
      return true;
    });
  }
});
