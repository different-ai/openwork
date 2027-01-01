import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { GATEWAY_EARLY_BUDGET_HEADER, GATEWAY_QUOTA_ADAPTER, PROVIDER_BUDGET_ERROR_CODE, PROVIDER_BUDGET_ERROR_MESSAGE } from "@openwork/types/den/inference";
import constants from "../../../constants.json" with { type: "json" };
import { createV2ProviderSessionBridge } from "../src/opencode-v2-provider-session.js";
import { verifyBudgetTransport } from "../src/provider-budget-transport.js";
import { nativeProtocolResponse } from "./fixtures/native-provider-protocol-fixtures.js";

const binary = process.env.OPENWORK_TEST_OPENCODE2 ?? "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode2";
const provider = `ipr_${"0".repeat(26)}`;
const model = "gwm_budgetfixture";
const quota = { error: { code: PROVIDER_BUDGET_ERROR_CODE, message: PROVIDER_BUDGET_ERROR_MESSAGE, type: "usage_limit_error", source: "openwork_gateway" } };
const marker = { "x-openwork-error-code": PROVIDER_BUDGET_ERROR_CODE, "x-openwork-usage-state": "blocked", "x-should-retry": "false" };

test("pinned native V2 retries throughput but not JSON or early committed provider budget denials", { timeout: 145_000 }, async (t) => {
  try { await access(binary); } catch { return t.skip("Set OPENWORK_TEST_OPENCODE2 to the pinned native V2 binary."); }
  const version = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 15_000 });
  assert.equal(version.stdout.match(/\bv?(\d+\.\d+\.\d+)\b/)?.[1], constants.opencodeV2Version, version.stderr);
  const root = await mkdtemp(join(process.env.OPENCODE_TEST_TMPDIR ?? tmpdir(), "openwork-budget-native-"));
  const plugin = join(root, "plugin");
  const config = join(root, "config");
  await Promise.all([mkdir(plugin), mkdir(config)]);
  const source = fileURLToPath(new URL("../src/opencode-plugins/openwork-gateway-quota-v2.ts", import.meta.url));
  const build = spawnSync("bun", ["build", source, "--target=node", "--format=esm", `--outfile=${join(plugin, "server.js")}`], { encoding: "utf8", timeout: 30_000 });
  assert.equal(build.status, 0, build.stderr);
  await writeFile(join(plugin, "package.json"), '{"type":"module"}');
  const portFinder = createServer();
  portFinder.listen(0, "127.0.0.1");
  await once(portFinder, "listening");
  const portAddress = portFinder.address();
  assert.ok(portAddress && typeof portAddress !== "string");
  const port = portAddress.port;
  await new Promise<void>((resolve) => portFinder.close(() => resolve()));

  let scenario: "json" | "early" | "delayed" | "throughput" = "json";
  let attempts = 0;
  const delayedTimers = new Set<ReturnType<typeof setTimeout>>();
  let denSession = { baseUrl: "https://den.example.invalid", token: "fixture-den-token", orgId: "org_fixture" };
  const upstream = async (url: string) => {
    if (url.startsWith("https://den.example.invalid/")) return Response.json({ inferenceProvider: { id: provider, apiKey: "ow_gw_fixture", providerConfig: { api: `https://gateway.example.invalid/api/v1/providers/${provider}`, npm: "@ai-sdk/openai-compatible" } } });
    assert.match(url, /\/chat\/completions$/);
    attempts++;
    if (scenario === "throughput") return attempts === 1
      ? Response.json({ error: { message: "Too many requests", type: "RateLimitError" } }, { status: 429, headers: { "retry-after": "1" } })
      : new Response(nativeProtocolResponse("openai", model, "Throughput recovered"), { headers: { "content-type": "text/event-stream" } });
    if (scenario === "json") return Response.json(quota, { status: 429, headers: marker });
    const wait = scenario === "delayed" ? 61_000 : 10;
    const encoder = new TextEncoder();
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(encoder.encode(": processing\n\n"));
      const timer = setTimeout(() => {
        delayedTimers.delete(timer);
        controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify(quota)}\n\n`));
        controller.close();
      }, wait);
      delayedTimers.add(timer);
    } }), { headers: { "content-type": "text/event-stream", [GATEWAY_EARLY_BUDGET_HEADER]: "1" } });
  };
  const bridge = await createV2ProviderSessionBridge(() => denSession, { fetch: upstream });
  const origin = new URL(bridge.url).origin;
  const binding = async () => (await fetch(bridge.url, { headers: { authorization: `Bearer ${bridge.token}` } })).json();
  const { inferenceKey } = await binding();
  const baseURL = `${origin}/api/v1/providers/${provider}`;
  let groqRequests = 0;
  const groq = createServer((request, response) => {
    request.resume();
    groqRequests++;
    response.writeHead(413, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { code: "rate_limit_exceeded", type: "tokens", message: "Request too large" } }));
  });
  groq.listen(0, "127.0.0.1");
  await once(groq, "listening");
  t.after(() => { groq.close(); });
  const groqAddress = groq.address();
  assert.ok(groqAddress && typeof groqAddress !== "string");
  await writeFile(join(config, "opencode.json"), JSON.stringify({
    providers: {
      [provider]: { name: "Fixture Gateway", package: "@ai-sdk/openai-compatible", settings: { baseURL, apiKey: inferenceKey }, models: { [model]: { name: "Fixture", limit: { context: 8192, output: 1024 } } } },
      groq: { name: "Groq", package: "@ai-sdk/openai-compatible", settings: { baseURL: `http://127.0.0.1:${groqAddress.port}/v1`, apiKey: "fixture" },
        models: { "fixture-chat": { name: "Chat", limit: { context: 8192, output: 1024 } } } },
    },
    plugins: [{ package: pathToFileURL(plugin).href, options: { groq: true, providers: { [provider]: baseURL } } }],
  }));
  const child = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
    cwd: root, env: { PATH: process.env.PATH, HOME: root, XDG_CONFIG_HOME: config, XDG_DATA_HOME: join(root, "data"), XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"),
      OPENCODE_CONFIG_DIR: config, OPENCODE_DB: join(root, "native.db"), OPENCODE_CONFIG_PROJECT_DISABLE: "1", OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_PASSWORD: "native-fixture" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output = `${output}${chunk}`.slice(-4000); });
  child.stderr.on("data", (chunk) => { output = `${output}${chunk}`.slice(-4000); });
  const closed = once(child, "close");
  t.after(async () => {
    for (const timer of delayedTimers) clearTimeout(timer);
    await bridge.close();
    if (child.exitCode === null) child.kill();
    await closed;
    await rm(root, { recursive: true, force: true });
  });
  async function call(path: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: body ? "POST" : "GET", headers: {
      authorization: `Basic ${Buffer.from("opencode:native-fixture").toString("base64")}`, "content-type": "application/json",
    }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5000) });
    const text = await response.text();
    assert.ok(response.ok, `${path} status ${response.status}: ${text}`);
    return text;
  }
  async function until(read: () => Promise<string>, match: (text: string) => boolean, ms: number) {
    const end = Date.now() + ms;
    let last = "";
    do {
      try { last = await read(); if (match(last)) return last; } catch (cause) { last = String(cause); }
      if (child.exitCode !== null) break;
      await delay(125);
    } while (Date.now() < end);
    throw new Error(`${scenario}: ${attempts} calls; ${last.slice(-2000)}; ${output}`);
  }
  await until(() => call("/api/model"), (text) => text.includes(model), 20_000);
  const fresh = JSON.parse(await call("/api/session", { title: "Token limit", location: { directory: root }, model: { providerID: "groq", id: "fixture-chat" } }));
  await call(`/api/session/${fresh.data.id}/prompt`, { text: "hey" });
  const rejected = await until(() => call(`/api/session/${fresh.data.id}/message`),
    text => text.includes("rate_limit_exceeded") && text.includes('"type":"idle"') && text.includes("compaction.failed"), 15_000);
  const outcome = JSON.parse(rejected).data.find((entry: { type: string }) => entry.type === "idle");
  assert.equal(outcome.outcome, "failed");
  assert.equal(outcome.error.status, 413);
  assert.equal(outcome.error.message, "Request too large");
  assert.match(rejected, /413/);
  assert.equal(groqRequests, 1, "a fresh prompt has no previous turns to summarize");
  for (const kind of ["json", "early", "delayed", "throughput"] as const) {
    scenario = kind;
    attempts = 0;
    const created = JSON.parse(await call("/api/session", { title: "Budget fixture", location: { directory: root }, model: { providerID: provider, id: model } }));
    await call(`/api/session/${created.data.id}/prompt`, { text: "Test the local fixture" });
    const terminal = await until(() => call(`/api/session/${created.data.id}/message`), (text) => text.includes(kind === "throughput" ? "Throughput recovered" : PROVIDER_BUDGET_ERROR_CODE), kind === "delayed" ? 75_000 : 15_000);
    if (kind !== "throughput") {
      assert.match(terminal, /429/);
      assert.ok(terminal.includes(GATEWAY_QUOTA_ADAPTER));
      const stored = /"body":"((?:[^"\\]|\\.)*)"/.exec(terminal);
      assert.ok(stored, "stored error has a bounded response body");
      const receipt: unknown = JSON.parse(JSON.parse(`"${stored[1]}"`)).openwork_transport;
      assert.deepEqual(verifyBudgetTransport(inferenceKey, origin, created.data.id, receipt), {
        route: baseURL, url: `${baseURL}/chat/completions`,
      });
      assert.equal(verifyBudgetTransport(inferenceKey, "http://127.0.0.1:1", created.data.id, receipt), null);
      assert.equal(verifyBudgetTransport(inferenceKey, origin, "ses_foreign", receipt), null);
      assert.equal(verifyBudgetTransport(inferenceKey, origin, created.data.id, undefined), null);
      if (kind === "delayed") {
        denSession = { ...denSession, token: "rotated-fixture-den-token" };
        const rotated = await binding();
        assert.equal(verifyBudgetTransport(rotated.inferenceKey, origin, created.data.id, receipt), null);
        denSession = { ...denSession, token: "fixture-den-token" };
      }
      await delay(2200);
    }
    assert.equal(attempts, kind === "throughput" ? 2 : 1, kind);
  }
});
