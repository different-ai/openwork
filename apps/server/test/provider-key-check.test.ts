import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { assertProviderKeyAccepted } from "../src/provider-key-check.js";
import { proxyOpencodeRequest, proxyOpencodeV2Request } from "../src/server.js";
import { serve } from "../src/serve-node.js";
import type { ServerConfig, WorkspaceInfo } from "../src/types.js";

const KEY = "synthetic-secret-key";
const invalidKey = { error: { message: "Invalid API Key", type: "invalid_request_error", code: "invalid_api_key" } };
const unauthenticated = { type: "error", error: { type: "authentication_error", message: "invalid key" } };

// Bodies recorded from each provider's own answer to a made-up key.
const refusals: Array<[provider: string, status: number, body: unknown]> = [
  ["openai", 401, invalidKey],
  ["groq", 401, invalidKey],
  ["anthropic", 401, unauthenticated],
  ["deepseek", 401, unauthenticated],
  ["opencode", 401, unauthenticated],
  ["opencode-go", 401, unauthenticated],
  ["google", 400, { error: { code: 400, status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }],
  ["openrouter", 401, { error: { message: "User not found.", code: 401 } }],
  ["mistral", 401, { detail: "Invalid API Key" }],
  ["xai", 400, { code: "invalid-argument", error: "Incorrect API key provided. You can obtain an API key from https://console.x.ai." }],
];

const check = (provider: string, answer: () => Response | Promise<Response>, options: { baseUrl?: unknown; environment?: NodeJS.ProcessEnv } = {}) => {
  const urls: string[] = [];
  return {
    urls,
    result: assertProviderKeyAccepted({
      provider, key: ` ${KEY} `, environment: options.environment ?? {}, timeoutMs: 50,
      readBaseUrl: async () => options.baseUrl,
      fetch: async (url, init) => {
        urls.push(url);
        assert.equal(init.method ?? "GET", "GET");
        assert.equal(init.body, undefined);
        return Promise.race([Promise.resolve(answer()), new Promise<never>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        })]);
      },
    }),
  };
};

for (const [provider, status, body] of refusals) test(`${provider} refusing a key stops the connection without revealing the key`, async () => {
  const { result, urls } = check(provider, () => Response.json(body, { status }));
  await assert.rejects(result, (error: Error & { code?: string; status?: number }) => {
    assert.equal(error.code, "provider_key_rejected");
    assert.equal(error.status, 422);
    assert.match(error.message, /didn’t accept this key/);
    assert.doesNotMatch(JSON.stringify([error, error.message]), new RegExp(KEY));
    return true;
  });
  assert.equal(urls.length, 1);
  assert.doesNotMatch(urls[0], new RegExp(KEY));
});

for (const [name, answer] of Object.entries<() => Response | Promise<Response>>({
  accepted: () => Response.json({ data: [] }),
  "rate limited": () => Response.json(invalidKey, { status: 429 }),
  "provider outage": () => Response.json(invalidKey, { status: 503 }),
  "limited key": () => Response.json({ error: { code: "missing_scope" } }, { status: 403 }),
  "401 for another reason": () => Response.json({ error: { message: "Missing scopes: api.model.read" } }, { status: 401 }),
  "401 from a network sign-in page": () => new Response("<html>Sign in</html>", { status: 401 }),
  offline: () => Promise.reject(new TypeError("fetch failed")),
  "no answer in time": () => new Promise<Response>(() => {}),
})) test(`a key is still saved when the check ends with: ${name}`, async () => {
  await check("openai", answer).result;
});

test("a key is only sent to the provider's own address, and only when that is the address in use", async () => {
  const refuse = () => Response.json(invalidKey, { status: 401 });
  for (const [provider, options] of [
    ["custom", {}],
    ["openai", { baseUrl: "https://proxy.example.test/v1" }],
    ["openai", { baseUrl: "not a url" }],
    ["openai", { environment: { OPENAI_BASE_URL: "https://proxy.example.test/v1" } }],
  ] as const) {
    const { result, urls } = check(provider, refuse, options);
    await result;
    assert.deepEqual(urls, [], JSON.stringify([provider, options]));
  }
  await assert.rejects(check("openai", refuse, { baseUrl: "https://api.openai.com/v1" }).result, { code: "provider_key_rejected" });
});

async function engineFixture(run: (input: {
  v2: (path: string, key: string, confirmed?: boolean) => Promise<Response>;
  v1: (provider: string, key: string, confirmed?: boolean) => Promise<Response>;
  writes: string[];
  probes: string[];
  setBaseUrl: (value: string) => void;
}) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "openwork-key-check-"));
  const previous = process.env.OPENWORK_RUNTIME_DB;
  process.env.OPENWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  const directory = join(root, "workspace");
  await mkdir(directory);
  const writes: string[] = [];
  const probes: string[] = [];
  let baseURL: string | undefined;
  let accounts = [{ type: "credential", id: "cred_old", label: "Groq", method: "key" }];
  const engine = await serve({ hostname: "127.0.0.1", port: 0, fetch: async (request) => {
    const { pathname } = new URL(request.url);
    if (request.method !== "GET") writes.push(`${request.method} ${pathname}`);
    if (pathname === "/config") return Response.json({ provider: baseURL ? { groq: { options: { baseURL } } } : {} });
    if (pathname === "/api/provider/groq") return Response.json({ data: { id: "groq", name: "Groq", settings: baseURL ? { baseURL } : {} } });
    if (pathname === "/api/integration/groq") return Response.json({ data: { id: "groq", connections: accounts } });
    if (pathname.endsWith("/connect/key")) accounts = [{ type: "credential", id: "cred_new", label: "Groq 2", method: "key" }, ...accounts];
    if (request.method === "DELETE") accounts = accounts.filter((item) => item.id !== pathname.split("/").at(-1));
    return pathname.startsWith("/auth/") ? Response.json(true) : new Response(null, { status: 204 });
  } });
  const engineUrl = `http://127.0.0.1:${engine.port}`;
  const workspace: WorkspaceInfo = { id: "ws_test", name: "Workspace", path: directory, preset: "starter", workspaceType: "local", baseUrl: engineUrl };
  const config: ServerConfig = {
    host: "127.0.0.1", port: 0, token: "test", hostToken: "host-test", configPath: join(root, "server.json"),
    approval: { mode: "auto", timeoutMs: 1000 }, corsOrigins: [], workspaces: [workspace], authorizedRoots: [], readOnly: false,
    startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated", logFormat: "json", logRequests: false,
    externalOpencode: false, opencodeBaseUrl: engineUrl, opencodeUsername: "opencode", opencodePassword: "engine-secret",
  };
  const realFetch = globalThis.fetch;
  const fetchMock = mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).hostname === "127.0.0.1") return realFetch(request);
    probes.push(request.url);
    return request.headers.get("authorization") === "Bearer working" ? Response.json({ data: [] }) : Response.json(invalidKey, { status: 401 });
  });
  const headers = (confirmed?: boolean) => ({
    "content-type": "application/json", ...(confirmed ? { "x-openwork-save-refused-key": "yes" } : {}),
  });
  try {
    await run({
      writes, probes, setBaseUrl: (value) => { baseURL = value; },
      v2: (path, key, confirmed) => {
        const url = new URL(`http://openwork.test/workspace/ws_test/opencode2${path}`);
        return proxyOpencodeV2Request({
          actor: { type: "host" }, config, workspace, url, proxyPath: `/opencode2${path}`,
          request: new Request(url, { method: "POST", headers: headers(confirmed), body: JSON.stringify({ key }) }),
          connection: { url: engineUrl, username: "opencode", password: "engine-secret" },
        });
      },
      v1: (provider, key, confirmed) => {
        const url = new URL(`http://openwork.test/workspace/ws_test/opencode/auth/${provider}`);
        const body = { type: "api", key };
        return proxyOpencodeRequest({
          config, workspace, url, proxyPath: `/opencode/auth/${provider}`, requestBody: body,
          request: new Request(url, { method: "PUT", headers: headers(confirmed), body: JSON.stringify(body) }),
        });
      },
    });
  } finally {
    fetchMock.mock.restore();
    await engine.stop();
    if (previous === undefined) delete process.env.OPENWORK_RUNTIME_DB; else process.env.OPENWORK_RUNTIME_DB = previous;
    await rm(root, { recursive: true, force: true });
  }
}

test("connecting or replacing a refused key leaves the engine's saved keys untouched", async () => {
  await engineFixture(async ({ v2, v1, writes }) => {
    await assert.rejects(v2("/api/integration/groq/connect/key", "wrong"), { code: "provider_key_rejected" });
    await assert.rejects(v2("/api/integration/groq/connections/cred_old/replace", "wrong"), { code: "provider_key_rejected" });
    await assert.rejects(v1("groq", "wrong"), { code: "provider_key_rejected" });
    assert.deepEqual(writes, []);
  });
});

test("only explicit confirmation saves a refused key and the automatic check still runs", async () => {
  await engineFixture(async ({ v2, v1, writes, probes }) => {
    assert.equal((await v2("/api/integration/groq/connect/key", "wrong", true)).status, 204);
    assert.equal((await v1("groq", "wrong", true)).status, 200);
    assert.deepEqual(writes, ["POST /api/integration/groq/connect/key", "PUT /auth/groq"]);
    assert.equal(probes.length, 2);
  });
});

test("an accepted key is saved on both engines", async () => {
  await engineFixture(async ({ v2, v1, writes, probes }) => {
    assert.equal((await v2("/api/integration/groq/connections/cred_old/replace", "working")).status, 204);
    assert.equal((await v2("/api/integration/groq/connect/key", "working")).status, 204);
    assert.equal((await v1("groq", "working")).status, 200);
    assert.deepEqual(writes, ["POST /api/integration/groq/connect/key", "DELETE /api/credential/cred_old", "POST /api/integration/groq/connect/key", "PUT /auth/groq"]);
    assert.equal(probes.length, 3);
  });
});

test("a provider pointed at another address is saved without contacting the original provider", async () => {
  await engineFixture(async ({ v2, v1, probes, setBaseUrl }) => {
    setBaseUrl("https://proxy.example.test/v1");
    assert.equal((await v2("/api/integration/groq/connect/key", "proxy-key")).status, 204);
    assert.equal((await v1("groq", "proxy-key")).status, 200);
    assert.deepEqual(probes, []);
  });
});
