import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createIncomingSandbox } from "../src/computers/incoming-sandbox.js";
import { translateComputerInput } from "../src/computers/input.js";
import { computerToolCallSchema } from "@openwork/types/den/computers";
import { computersFixture } from "./fixtures/computers.js";
import { createMicrosandboxProvider } from "@openwork/sandbox-microsandbox";
import { createSandboxToolHost } from "../src/sandbox-tool-host.js";
import { sandboxImagePin } from "../src/packaged-sandbox-assets.js";
import { randomUUID } from "node:crypto";
import { createLocalSandboxRuntime } from "../src/local-sandbox-runtime.js";

test("the selected Local sandbox has internet access without sharing its network with Force mode", {
  skip: process.env.MICROSANDBOX_LIVE !== "1" || process.env.OPENWORK_LIVE_GITHUB !== "1", timeout: 150_000,
}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "sandbox-selection-")));
  const dir = join(root, "work");
  await mkdir(dir);
  await writeFile(join(root, "unshared"), "private");
  const config = computersFixture(dir, root);
  config.workspaces = [{ id: "test", workspaceType: "local", name: "Test", preset: "starter", path: dir }];
  let force = false;
  const runtime = createLocalSandboxRuntime(config, {
    settings: async () => ({ useSandbox: force, forceSandbox: force }),
    access: async () => ({ scope: "test", enabled: true }), externalDirectories: async () => ({}),
  });
  t.after(async () => { await runtime.close(); await rm(root, { recursive: true, force: true }); });
  const options = { sessionID: "test", signal: t.signal };
  const command = `set -e
test ! -e ../unshared
test "$(id -u)" = 0
git ls-remote https://github.com/different-ai/openwork.git HEAD
touch /tmp/selection-marker
echo online > proof`;
  const online = await runtime.executeComputerCall(dir, { tool: "shell", input: { command, cwd: dir, timeoutMs: 60_000 } }, options);
  assert.equal(online.metadata.exitCode, 0, online.content[0]?.text);
  assert.match(online.content[0]!.text, /[0-9a-f]{40}\s+HEAD/);
  force = true;
  const offline = await runtime.execute(dir, "shell", {
    command: `test -f proof && test ! -e /tmp/selection-marker && test -z "$(ip route)"`,
  }, options);
  assert.equal(offline.metadata.exitCode, 0, offline.content[0]?.text);
});

test("an unattended job keeps only its own guest active, then idle shutdown resumes", {
  skip: process.env.MICROSANDBOX_LIVE !== "1", timeout: 200_000,
}, async t => {
  const provider = createMicrosandboxProvider({ image: sandboxImagePin().reference, network: { egress: "none" } });
  const handle = await provider.create({
    idempotencyKey: `job-${randomUUID()}`, image: provider.currentImage(), labels: {}, env: {}, storage: [], exposePorts: [],
    lifecycle: { autoStopMinutes: 0.75 },
  }, { timeoutMs: 30_000 });
  t.after(() => provider.destroy(handle, { timeoutMs: 15_000 }));
  const host = createSandboxToolHost({ provider, acquire: async () => handle, cwd: "/tmp" });
  const launch = await host.execute("shell", { command: "sleep 55; echo finished > frame", background: true });
  assert.equal(launch.metadata.exitCode, 0);
  await delay(72_000, undefined, { signal: t.signal });
  assert.equal((await provider.inspect(handle)).state, "running");
  assert.equal((await host.execute("shell", { command: "cat frame" })).content[0]?.text.trim(), "finished");
  await delay(55_000, undefined, { signal: t.signal });
  assert.equal((await provider.inspect(handle)).state, "stopped");
});

test("a memory-heavy background job outlives the foreground deadline and leaves the Computer usable", {
  skip: process.env.MICROSANDBOX_LIVE !== "1", timeout: 210_000,
}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "sandbox-job-")));
  const sandbox = createIncomingSandbox(computersFixture(root), { admit: async () => true });
  t.after(async () => { await sandbox.close(); await rm(root, { recursive: true, force: true }); });
  const shell = async (command: string, background = false) => {
    const input = translateComputerInput("shell", { command, background }, "/shared");
    const call = computerToolCallSchema.parse({ tool: "shell", input });
    const result = await sandbox.run(call, [], t.signal, "b".repeat(64));
    assert.equal(result.metadata.exitCode, 0, result.content[0]?.text);
    return result.content[0]!.text.trim();
  };
  t.diagnostic(await shell("nproc; free -m; grep oom_kill /proc/vmstat"));
  const launch = await shell(`set -e
awk 'BEGIN { for (i=1;i<=600;i++) a[i]=sprintf("%01048576d",i); print length(a[600]) }'
sleep 123
printf '%s' "render complete" > result.txt
exit 17`, true);
  const job = launch.match(/\/tmp\/openwork-job\.[a-zA-Z0-9]+/)?.[0];
  assert.ok(job, launch);
  assert.equal(await shell(`test ! -e ${job}/exit && pwd`), "/shared");
  await delay(123_000, undefined, { signal: t.signal });
  await shell(`for i in $(seq 1 20); do test -s ${job}/exit && exit 0; sleep 1; done; exit 1`);
  assert.equal(await shell(`cat ${job}/log`), "1048576");
  assert.equal(await shell(`cat ${job}/exit`), "17");
  assert.equal(await shell("cat result.txt"), "render complete");
  assert.equal(await shell("grep oom_kill /proc/vmstat"), "oom_kill 0");
});
