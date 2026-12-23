import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createV2SessionHomes } from "../src/opencode-v2-session-home.js";
import { serve } from "../src/serve-node.js";
import { proxyOpencodeV2Request } from "../src/server.js";
import type { ServerConfig, WorkspaceInfo } from "../src/types.js";

test("paired permission and form reads share only concurrent session lookups and honor cancellation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pending-reads-"));
  const workspace: WorkspaceInfo = { id: "ws_test", name: "Test", path: root, preset: "starter", workspaceType: "local" };
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test", hostToken: "test-host", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [workspace], authorizedRoots: [root], readOnly: false,
    startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
  };
  const id = "ses_test";
  const session = `/api/session/${id}`;
  let lookups = 0;
  let nextRequest = Promise.withResolvers<void>();
  let resume = Promise.withResolvers<void>();
  const engine = await serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === session) {
      lookups++;
      nextRequest.resolve();
      await resume.promise;
      return Response.json({ data: { id, location: { directory: root } } });
    }
    return Response.json({ path: pathname });
  } });
  t.after(async () => {
    resume.resolve();
    await engine.stop();
    await rm(root, { recursive: true, force: true });
  });
  await createV2SessionHomes(config, async () => null).created(id, root);
  const connection = { url: `http://127.0.0.1:${engine.port}`, username: "test", password: "fixture" };
  const get = async (kind: string, signal?: AbortSignal) => {
    const proxyPath = `/opencode2${session}/${kind}`;
    const url = new URL(`http://openwork.test/workspace/${workspace.id}${proxyPath}`);
    const response = await proxyOpencodeV2Request({
      actor: { type: "host" }, config, workspace, url, proxyPath, connection, request: new Request(url, { signal }),
    });
    return response.json();
  };
  const pair = Promise.all([get("form"), get("permission")]);
  await nextRequest.promise;
  resume.resolve();
  assert.deepEqual(await pair, [{ path: `${session}/form` }, { path: `${session}/permission` }]);
  assert.equal(lookups, 1);
  nextRequest = Promise.withResolvers<void>();
  resume = Promise.withResolvers<void>();
  const controller = new AbortController();
  const leaving = get("permission", controller.signal);
  const staying = get("form");
  await nextRequest.promise;
  controller.abort();
  await assert.rejects(leaving, { name: "AbortError" });
  resume.resolve();
  assert.deepEqual(await staying, { path: `${session}/form` });
  assert.equal(lookups, 2);
  await get("permission");
  assert.equal(lookups, 3);

  resume = Promise.withResolvers<void>();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadline = t.mock.method(AbortSignal, "timeout", (ms: number) => timeout(ms === 10_000 ? 50 : ms));
  await assert.rejects(get("form"), { status: 504, code: "engine_read_timeout" });
  deadline.mock.restore();
  resume.resolve();
  assert.deepEqual(await get("permission"), { path: `${session}/permission` });
});
