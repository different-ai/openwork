import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createDesktopUpdateModeCache } from "../src/desktop-update-mode-cache.js";
import { managedDesktopPolicy } from "../src/managed-desktop-policy.js";
import { startServer } from "../src/server.js";
import { runtimeDbPath } from "../src/runtime-db.js";
import { readDesktopUpdateMode, resolveUpdatePolicy } from "../../desktop/electron/update-policy.mjs";
import type { ServerConfig } from "../src/types.js";

async function fixture() {
  const temp = await mkdtemp(join(tmpdir(), "desktop-update-mode-"));
  // The server starts an engine on the OpenCode history it finds; keep it off the developer's own.
  const previousDatabase = process.env.OPENCODE_DB;
  process.env.OPENCODE_DB = join(temp, "opencode.db");
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test", hostToken: "test-host", configPath: join(temp, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [], authorizedRoots: [],
    readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const cleanup = async () => {
    if (previousDatabase === undefined) delete process.env.OPENCODE_DB;
    else process.env.OPENCODE_DB = previousDatabase;
    await rm(temp, { recursive: true, force: true });
  };
  return { config, cleanup };
}

test("policy survives restart and token rotation without granting an unverified session in-app updates", async () => {
  const { config, cleanup } = await fixture();
  const scope = { origin: "https://den.example.test", organizationId: "org_a", memberId: "member_a" };
  try {
    const cache = createDesktopUpdateModeCache(config);
    assert.equal(await cache.read(scope.origin), null);
    await cache.write({ ...scope, mode: "managed" });
    const reopened = createDesktopUpdateModeCache(config);
    await reopened.begin(scope);
    assert.equal(await reopened.read(scope.origin), "managed");
    await reopened.write({ ...scope, mode: "in_app" });
    await reopened.begin(scope);
    assert.equal(await reopened.read(scope.origin), null);
    await reopened.write({ ...scope, memberId: "member_b", mode: "managed" });
    await reopened.begin({ ...scope, organizationId: "org_b" });
    assert.equal(await reopened.read(scope.origin), null);
  } finally {
    await cleanup();
  }
});

test("authenticated desktop config accepts old Den, applies scoped mode, and retains it on sign-out", async () => {
  const { config, cleanup } = await fixture();
  let answer: Record<string, unknown> = {};
  const den = createServer((request, response) => {
    assert.match(request.headers.authorization ?? "", /^Bearer fixture-/);
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(answer));
  });
  try {
    await new Promise<void>(resolve => den.listen(0, "127.0.0.1", resolve));
    const address = den.address();
    assert(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    config.trustedDenOrigin = origin;
    const app = await startServer(config, { deferManagedEngineStartup: true });
    const local = { baseUrl: `http://127.0.0.1:${app.port}`, clientToken: config.token };
    const runtimeDb = runtimeDbPath(config);
    const service = {
      desktopUpdateMode: async (refresh: boolean) => ({ mode: await readDesktopUpdateMode({ server: local, origin, runtimeDb, refresh }) }),
      setSession: async ({ orgId, token }: { baseUrl: string; orgId: string; token: string }) => {
        const response = await fetch(`${local.baseUrl}/den-session/identity`, {
          method: "PUT", headers: { "X-OpenWork-Host-Token": config.hostToken, "Content-Type": "application/json" },
          body: JSON.stringify({ baseUrl: `${origin}/api/den`, orgId, token }), signal: AbortSignal.timeout(5_000),
        });
        assert.equal(response.status, 204);
      },
      clearSession: () => managedDesktopPolicy(config).clearSession(),
    };
    try {
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: null });
    await service.setSession({ baseUrl: origin, orgId: "org_a", token: "fixture-initial" });
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "in_app" });
    await service.setSession({ baseUrl: origin, orgId: "org_a", token: "fixture-legacy-rotated" });
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "in_app" });
    answer = { desktopUpdatePolicy: { mode: "managed", organizationId: "org_a", memberId: "member_a" } };
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "managed" });
    await service.setSession({ baseUrl: origin, orgId: "org_a", token: "fixture-rotated" });
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "managed" });
    answer = {};
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "managed" });
    await service.clearSession();
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "managed" });
    answer = { desktopUpdatePolicy: { mode: "managed", organizationId: "org_a", memberId: "member_a" } };
    await service.setSession({ baseUrl: origin, orgId: "org_b", token: "fixture-other-org" });
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: null });
    await service.setSession({ baseUrl: origin, orgId: "org_a", token: "fixture-returned" });
    assert.deepEqual(await service.desktopUpdateMode(true), { mode: "managed" });
    assert.equal(await readDesktopUpdateMode({ server: local, origin: "https://other.example.test", runtimeDb }), null);
    } finally {
      await app.stop();
    }
    const offlineMode = await readDesktopUpdateMode({ server: local, origin, runtimeDb });
    assert.equal(resolveUpdatePolicy(null, offlineMode, "public").managed, true);
    assert.equal(await readDesktopUpdateMode({ server: local, origin: "https://other.example.test", runtimeDb }), null);
  } finally {
    den.closeAllConnections();
    await new Promise<void>(resolve => den.close(() => resolve()));
    await cleanup();
  }
});
