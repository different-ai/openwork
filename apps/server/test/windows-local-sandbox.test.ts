import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLocalSandboxRuntime } from "../src/local-sandbox-runtime.js";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { writeGlobalRuntimeOpencodeConfig } from "../src/runtime-opencode-config-store.js";
import { resolveSandboxMounts, sandboxMountFingerprint, sandboxMountFingerprintForWrite, sandboxMountGrants } from "../src/sandbox-mounts.js";
import { createSandboxToolsBridge } from "../src/sandbox-tools-bridge.js";
import { serve } from "../src/serve-node.js";
import type { ServerConfig } from "../src/types.js";
import { createWindowsSandboxSetup } from "../src/windows-sandbox-setup.js";
import { closeWorkspaceKvStoreForTests } from "../src/workspace-kv-store.js";

test("Windows grants keep drive identities and never widen a read-only workspace", () => {
  const grants = sandboxMountGrants("C:\\Work Space", {
    "*": "ask", "D:/Reference/*": "allow", "E:\\Reference\\*": "allow", "C:/Private/*": "deny",
  }, true, "win32");
  assert.deepEqual(grants, [
    { hostPath: "C:\\Work Space", guestPath: "/workspace", access: "ro" },
    { hostPath: "D:\\Reference", guestPath: "/mnt/d/Reference", access: "ro" },
    { hostPath: "E:\\Reference", guestPath: "/mnt/e/Reference", access: "ro" },
  ]);
  assert.equal(sandboxMountGrants("C:\\Work", { "D:/docs/*": "allow", "d:\\DOCS/*": "deny" }, false, "win32").length, 1);
  assert.throws(() => sandboxMountGrants("C:\\Work", { "c:/WORK/private/*": "ask" }, false, "win32"), /restricted subtree/);
  assert.throws(() => sandboxMountGrants("C:\\Work", { "D:/docs/*": "allow", "d:/DOCS/private/*": "deny" }, false, "win32"), /restricted subtree/);
});

test("drive roots, device paths, UNC and ambiguous folder rules fail closed", () => {
  for (const path of ["C:\\", "C:relative", "\\\\server\\share", "\\\\?\\C:\\data", "D:\\..\\data", "C:/bad.", "C:/NUL", "C:/data:stream", "C:/a//b", "/tmp"]) {
    assert.throws(() => sandboxMountGrants(path, {}, false, "win32"), path);
    assert.throws(() => sandboxMountGrants("C:\\Work", { [`${path}/*`]: "allow" }, false, "win32"), path);
  }
  assert.throws(() => sandboxMountGrants("C:\\Work", { "D:/data/**": "allow" }, false, "win32"));
});

test("Windows canonical checks agree at preparation and grant change, and reject redirected folders", { skip: process.platform !== "win32" }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ow-mount-")));
  const project = join(root, "project");
  const state = join(root, "state");
  const alias = join(root, "link");
  try {
    await mkdir(project);
    await mkdir(state);
    await symlink(state, alias, "junction");
    const plan = sandboxMountGrants(project, {});
    const mounts = await resolveSandboxMounts(plan, [state]);
    assert.equal(sandboxMountFingerprintForWrite(project, {}, false, [state]), sandboxMountFingerprint(mounts));
    await assert.rejects(resolveSandboxMounts(sandboxMountGrants(alias, {}), [state]), /protected runtime/);
    await assert.rejects(resolveSandboxMounts(sandboxMountGrants(alias, {}), []));
    assert.throws(() => sandboxMountFingerprintForWrite(alias, {}, false, [state]), /protected runtime/);
    await assert.rejects(resolveSandboxMounts(plan, [state], { [`${project.toUpperCase()}/private/*`]: "deny" }), /restricted/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Windows answers the sandbox readiness check without administrator rights", { skip: process.platform !== "win32" }, async () => {
  const { state } = await createWindowsSandboxSetup({ libraryPresent: async () => false }).readiness();
  assert.ok(["turn_on", "restart", "firmware"].includes(state), state);
});

test("Windows Force blocks host execution when the rollout is off or the guest fails to start", {
  skip: process.platform !== "win32",
}, () => exerciseBridge(false));

test("Windows local bridge enforces Force in a real guest and after rollback", {
  skip: process.platform !== "win32" || process.env.MICROSANDBOX_LIVE !== "1", timeout: 360_000,
}, () => exerciseBridge(true));

async function exerciseBridge(live: boolean) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ow-live-")));
  const workspace = join(root, "My Project");
  const reference = join(root, "Reference");
  const previous = process.env.MSB_HOME;
  process.env.MSB_HOME = join(root, "msb");
  let enabled = false;
  const den = await serve({ hostname: "127.0.0.1", port: 0, fetch: request => {
    const path = new URL(request.url).pathname;
    if (path === "/v1/org") return Response.json({ features: { windowsLocalSandbox: enabled } });
    if (path === "/v1/me/desktop-config") return Response.json({ agentPermissions: { rules: [
      { action: "host_execution", resource: "*", effect: "deny", source: "Everyone" },
    ] } });
    return new Response(null, { status: 404 });
  } });
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "client", hostToken: "host", configPath: join(root, "runtime", "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [{ id: "project", path: workspace, name: "Project", preset: "starter", workspaceType: "local" }],
    authorizedRoots: [], readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const policy = managedDesktopPolicy(config, { sandboxFreshnessMs: 0 });
  let starts = 0;
  const runtime = createLocalSandboxRuntime(config, live ? {} : {
    provider: async () => { starts++; throw new Error("Windows Hypervisor Platform unavailable"); },
  });
  const bridge = await createSandboxToolsBridge(config, runtime);
  const request = (operation: string, name?: string, input?: unknown) => fetch(bridge.url, {
    method: "POST", headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
    body: JSON.stringify({ operation, directory: workspace, name, input, sessionId: "test" }),
  });
  const execute = async (name: string, input: unknown) => {
    const response = await request("execute", name, input);
    const text = await response.text();
    assert.equal(response.status, 200, `${name}: ${text}`);
    return text;
  };
  const blocked = async () => {
    assert.deepEqual(await (await request("status")).json(), { mode: "only" });
    assert.equal((await request("host")).status, 503);
    assert.equal((await request("execute", "shell", { command: "echo forbidden" })).status, 503);
  };
  try {
    await mkdir(workspace);
    await mkdir(reference);
    await writeFile(join(reference, "input.txt"), "granted");
    await policy.setSession({ baseUrl: `http://127.0.0.1:${den.port}`, orgId: "org_fixture", token: "fixture" });
    await blocked();
    assert.equal(starts, 0);
    enabled = true;
    if (!live) {
      await blocked();
      assert.equal(starts, 1);
      assert.equal(runtime.snapshot(workspace).error?.code, "virtualization_unavailable");
      assert.equal((await request("host")).status, 503);
      return;
    }
    await writeGlobalRuntimeOpencodeConfig(config, current => ({ ...current, permission: { external_directory: { [`${reference}/*`]: "allow" } } }));
    const path = "/workspace/result.txt";
    const input = `/mnt/${reference[0].toLowerCase()}/${reference.slice(3).replaceAll("\\", "/")}/input.txt`;
    assert.match(await execute("shell", { command: "uname -s; pwd" }), /Linux\\n\/workspace/);
    assert.match(await execute("read", { path: input }), /granted/);
    await execute("write", { path, content: "first" });
    await execute("edit", { path, oldString: "first", newString: "second" });
    assert.match(await execute("glob", { pattern: "*.txt" }), /result\.txt/);
    assert.match(await execute("grep", { pattern: "second" }), /result\.txt/);
    assert.equal(await readFile(join(workspace, "result.txt"), "utf8"), "second");
    assert.equal((await request("host")).status, 503);
    await writeGlobalRuntimeOpencodeConfig(config, current => ({ ...current, permission: { external_directory: {} } }));
    assert.equal((await request("execute", "read", { path: input })).status, 503);
    assert.match(await execute("read", { path }), /second/);
    enabled = false;
    await blocked();
  } finally {
    await bridge.close();
    await runtime.close();
    await policy.clearSession();
    await den.stop();
    await closeWorkspaceKvStoreForTests(config);
    if (previous === undefined) delete process.env.MSB_HOME;
    else process.env.MSB_HOME = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
