import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { createLocalSandboxRuntime } from "../src/local-sandbox-runtime.js";
import { writeSandboxSettings } from "../src/sandbox-settings-store.js";
import type { ServerConfig } from "../src/types.js";

// From apps/server: MICROSANDBOX_LIVE=1 node --conditions=development --import tsx --test test/local-sandbox-toolchain.live.test.ts
// The host downloads the pinned images. Guest commands never need a public endpoint or credentials.
test("switching the toolchain on supplies Python and Git without enabling guest egress; switching it off restores Alpine", {
  skip: process.env.MICROSANDBOX_LIVE !== "1" && "set MICROSANDBOX_LIVE=1 to boot real local microVMs",
  timeout: 400_000,
}, async t => {
  // Keep the SDK's Unix socket paths short and never reuse an existing VM or runtime database.
  const root = await realpath(await mkdtemp("/tmp/ow-tc-"));
  const workspace = join(root, "project");
  const oldHome = process.env.MSB_HOME;
  const oldDb = process.env.OPENWORK_RUNTIME_DB;
  process.env.MSB_HOME = join(root, "msb");
  process.env.OPENWORK_RUNTIME_DB = join(root, "runtime", "runtime.sqlite");
  t.after(async () => {
    if (oldHome === undefined) delete process.env.MSB_HOME; else process.env.MSB_HOME = oldHome;
    if (oldDb === undefined) delete process.env.OPENWORK_RUNTIME_DB; else process.env.OPENWORK_RUNTIME_DB = oldDb;
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(workspace);
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "fixture-client", hostToken: "fixture-host", configPath: join(root, "runtime", "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [],
    workspaces: [{ id: "toolchain-fixture", path: workspace, name: "Toolchain test", preset: "starter", workspaceType: "local" }],
    authorizedRoots: [], readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  await writeSandboxSettings(config, { useSandbox: true, forceSandbox: false });
  let localSandboxToolchain = false;
  const runtime = createLocalSandboxRuntime(config, {
    access: async () => ({ enabled: true, scope: "fixture", localSandboxToolchain }),
  });
  const shell = async (command: string) => {
    const result = await runtime.execute(workspace, "shell", { command, timeoutMs: 10_000 });
    const text = result.content.map(part => part.text).join("\n").trim();
    assert.equal(result.metadata.exitCode, 0, text || command);
    return text;
  };
  const baseline = async () => {
    const output = await shell("set -eu; cat /etc/alpine-release; for tool in python3 git; do if command -v \"$tool\"; then exit 1; fi; done");
    assert.match(output, /^3\.\d+\.\d+$/);
    return `Alpine ${output}; python3 and git not on PATH`;
  };
  try {
    t.diagnostic(`off: ${await baseline()}`);
    localSandboxToolchain = true;
    const versions = await shell("set -eu; python3 --version; git --version");
    assert.match(versions, /^Python 3\.[\d.]+\ngit version [\d.]+$/);
    t.diagnostic(`on: ${versions.replace("\n", "; ")}`);
    // TEST-NET-1 is reserved for documentation. Only accept a local no-route/denial, not a timeout or refusal from a remote endpoint.
    const network = await shell(`python3 - <<'PY'
import errno, socket
with socket.socket() as sock:
    sock.settimeout(2)
    code = sock.connect_ex(('192.0.2.1', 443))
    if code not in (errno.ENETUNREACH, errno.EACCES, errno.EPERM):
        raise SystemExit(f'unexpected connect result: {code}')
    print(errno.errorcode[code])
PY`);
    assert.match(network, /^(ENETUNREACH|EACCES|EPERM)$/);
    t.diagnostic(`on: outbound TCP denied (${network})`);
    localSandboxToolchain = false;
    t.diagnostic(`off again: ${await baseline()}`);
  } finally {
    await runtime.close();
  }
});
