/** @jsxImportSource react */
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act } from "react";
import type { UIMessage } from "ai";
import { QueryClientProvider } from "@tanstack/react-query";
import { PROVIDER_BUDGET_ERROR_CODE, PROVIDER_BUDGET_ERROR_MESSAGE } from "@openwork/types/den/inference";
import constants from "../../../constants.json";
import type { ServerConfig } from "../../server/src/types";

const binary = process.env.OPENWORK_TEST_OPENCODE2 ?? "/Applications/OpenWork.app/Contents/Resources/sidecars/opencode2";
const provider = `ipr_${"0".repeat(26)}`;
const model = "gwm_budget_fixture";
const workspaceId = "ws_budget_fixture";
const otherWorkspaceId = "ws_other_fixture";
const token = "budget-client-fixture";
const hostToken = "budget-host-fixture";
const identity = { token: "budget-den-fixture", orgId: "org_budget_fixture" };

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function storedReceipt(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(storedReceipt).find(Boolean);
  if (!record(value)) return undefined;
  if (record(value.response) && typeof value.response.body === "string") {
    try {
      const body: unknown = JSON.parse(value.response.body);
      if (record(body) && body.openwork_transport) return body.openwork_transport;
    } catch { return undefined; }
  }
  return Object.values(value).map(storedReceipt).find(Boolean);
}

async function countNativeRetries(response: Response, sessionId: string) {
  if (!response.ok || !response.body) throw new Error(`Native event stream unavailable (${response.status})`);
  const decoder = new TextDecoder();
  let buffer = "";
  let retries = 0;
  for await (const chunk of response.body) {
    const lines = (buffer + decoder.decode(chunk, { stream: true })).split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const value: unknown = JSON.parse(line.slice(5));
      const event: unknown = typeof value === "string" ? JSON.parse(value) : value;
      if (!record(event) || !record(event.data) || event.data.sessionID !== sessionId) continue;
      if (event.type === "session.retry.scheduled") retries++;
      if (event.type === "session.execution.failed") return retries;
    }
  }
  throw new Error("Missing raw native failure event");
}

async function until<T>(read: () => Promise<T>, match: (value: T) => boolean, description: string) {
  const end = Date.now() + 25_000;
  do {
    const result = await read();
    if (match(result)) return result;
    await delay(150);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}

test("native V2 loopback budget stops render inline live and after reopening; throughput retains Retry", async () => {
  const version = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 15_000 });
  expect(version.stdout?.match(/\bv?(\d+\.\d+\.\d+)\b/)?.[1], "Set OPENWORK_TEST_OPENCODE2 to the pinned binary").toBe(constants.opencodeV2Version);
  const root = await realpath(await mkdtemp(join(tmpdir(), "openwork-native-budget-card-")));
  const directory = join(root, "desk");
  const otherDirectory = join(root, "other");
  const overrides = {
    HOME: root, XDG_CONFIG_HOME: join(root, "config"), XDG_DATA_HOME: join(root, "data"),
    XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"), OPENWORK_RUNTIME_DB: join(root, "runtime.sqlite"),
    OPENWORK_OPENCODE2_BIN: binary, OPENWORK_ENGINE_V2_PREVIEW: "chat", OPENCODE_DISABLE_MODELS_FETCH: "true",
  };
  const previous = Object.entries(overrides).map(([key]) => [key, process.env[key]] as const);
  const cleanup: Array<() => unknown> = [];
  Object.assign(process.env, overrides);
  let attempts = 0;
  let throughput = false;
  const streamAbort = new AbortController();
  try {
    await Promise.all([mkdir(directory), mkdir(otherDirectory)]);
    const gateway = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      if (request.method !== "POST" || new URL(request.url).pathname !== `/api/v1/providers/${provider}/chat/completions`) return new Response(null, { status: 404 });
      attempts++;
      if (throughput) return Response.json({ error: { message: "Too many requests", type: "rate_limit_error" } }, { status: 429,
        headers: attempts === 1 ? { "retry-after": "1" } : { "x-should-retry": "false" } });
      return Response.json({ error: { message: PROVIDER_BUDGET_ERROR_MESSAGE, type: "usage_limit_error", code: PROVIDER_BUDGET_ERROR_CODE, source: "openwork_gateway" } }, { status: 429,
        headers: { "x-openwork-error-code": PROVIDER_BUDGET_ERROR_CODE, "x-openwork-usage-state": "blocked", "x-should-retry": "false" } });
    } });
    cleanup.push(() => gateway.stop(true));
    const direct = `http://127.0.0.1:${gateway.port}/api/v1/providers/${provider}`;
    const summary = { id: provider, providerId: "fixture", name: "Fixture provider", source: "openwork_gateway", credentialStatus: "ready",
      providerConfig: { npm: "@ai-sdk/openai-compatible", api: direct, options: { baseURL: direct }, env: ["FIXTURE_API_KEY"] },
      models: [{ id: model, name: "Fixture model", config: { id: model, name: "Fixture model", limit: { context: 8192, output: 1024 } } }],
    };
    const denReads = new Set<string>();
    const den = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname.replace(/^\/api\/den/, "");
      denReads.add(path);
      if (path === "/v1/llm-providers") return Response.json({ llmProviders: [] });
      if (path === "/v1/me") return Response.json({ user: { id: "usr_fixture" }, session: { activeOrganizationId: identity.orgId } });
      if (path === "/v1/inference-providers") return Response.json({ inferenceProviders: [summary] });
      if (path === `/v1/inference-providers/${provider}/connect`) return Response.json({ inferenceProvider: { ...summary, apiKey: "ow_gw_fixture_key" } });
      return new Response(null, { status: 404 });
    } });
    cleanup.push(() => den.stop(true));
    const transport = { fetch, Request, Response, Headers, AbortSignal, AbortController, DOMException, crypto,
      ReadableStream, WritableStream, TransformStream, TextEncoder, TextDecoder };
    GlobalRegistrator.register({ url: "http://localhost/" });
    cleanup.push(() => GlobalRegistrator.unregister());
    // Happy DOM is for rendering the card, not for replacing Bun's real
    // streaming transport (the OpenWork host also uses it for loopback calls).
    Object.assign(globalThis, transport);
    const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    cleanup.push(() => Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct));
    const denBase = `http://127.0.0.1:${den.port}`;
    localStorage.setItem("openwork.den.baseUrl", denBase);
    localStorage.setItem("openwork.den.authToken", identity.token);
    localStorage.setItem("openwork.den.activeOrgId", identity.orgId);
    const { readGatewayUsageScope } = await import("../src/app/lib/gateway-usage-scope");
    const { rememberManagedGatewayProviders } = await import("../src/react-app/domains/connections/provider-auth/managed-gateway-registration");
    const scope = readGatewayUsageScope();
    const apiBase = scope.apiBaseUrl ?? denBase;
    rememberManagedGatewayProviders(scope, [{ ...summary, gatewayBaseUrl: direct }]);

    const { startServer } = await import("../../server/src/server");
    const config: ServerConfig = {
      host: "127.0.0.1", port: 0, token, hostToken, configPath: join(root, "server.json"), approval: { mode: "auto", timeoutMs: 1000 },
      corsOrigins: [], authorizedRoots: [root], readOnly: false, startedAt: Date.now(), tokenSource: "generated", hostTokenSource: "generated",
      logFormat: "json", logRequests: false,
      workspaces: [{ id: workspaceId, name: "Budget fixture", path: directory, preset: "starter", workspaceType: "local" },
        { id: otherWorkspaceId, name: "Other fixture", path: otherDirectory, preset: "starter", workspaceType: "local" }],
    };
    const server = await startServer(config);
    cleanup.push(() => server.stop());
    const base = `http://127.0.0.1:${server.port}`;
    const workspace = `/workspace/${workspaceId}`;
    const enginePath = `${workspace}/opencode2`;
    const baseUrl = `${base}${enginePath}`;
    const call = (path: string, body?: unknown, host = false, method = body === undefined ? "GET" : "POST") => fetch(`${base}${path}`, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(host ? { "x-openwork-host-token": hostToken } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000),
    });
    expect((await call("/den-session", { ...identity, baseUrl: apiBase }, true, "PUT")).status).toBe(204);
    await until(async () => (await call("/experimental/engine-v2-preview/status")).json(), value => record(value) && value.running === true, "native sidecar");
    await until(async () => (await call(`${enginePath}/api/model`)).text(), text => text.includes(model), "live managed model").catch(error => {
      throw new Error(`Live catalog not ready; Den routes: ${[...denReads].join(", ")}`, { cause: error });
    });

    const { createClientV2 } = await import("../src/app/lib/opencode-v2-adapter");
    const { __createWorkspaceSessionSyncForTest, __applySessionSyncEventForTest, trackWorkspaceSessionSync, transcriptKey } = await import("../src/react-app/domains/session/sync/session-sync");
    const { snapshotToUIMessages } = await import("../src/react-app/domains/session/sync/usechat-adapter");
    const { getReactQueryClient } = await import("../src/react-app/infra/query-client");
    const queryClient = getReactQueryClient();
    cleanup.push(() => queryClient.clear());
    const { createRoot } = await import("react-dom/client");
    const { MemoryRouter } = await import("react-router");
    const { TooltipProvider } = await import("../src/components/ui/tooltip");
    const { DenAuthProvider } = await import("../src/react-app/domains/cloud/den-auth-provider");
    const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform");
    const { MessageListProvider } = await import("../src/components/chat/message-list-provider");
    const { MessageList } = await import("../src/components/chat/message-list");
    const container = document.createElement("div");
    document.body.append(container);
    const reactRoot = createRoot(container);
    cleanup.push(() => act(async () => reactRoot.unmount()));
    const platform = createDefaultPlatform();
    const noop = () => {};
    const user: UIMessage = { id: "fixture-user", role: "user", parts: [{ type: "text", text: "Test the model" }] };
    const card = async (sessionId: string, messages: UIMessage[], budget: boolean) => {
      const kinds = messages.flatMap(message => message.parts.flatMap(part => {
        const metadata = part.type === "text" ? part.providerMetadata?.opencode?.sessionError : undefined;
        return record(metadata) ? [metadata.kind] : [];
      }));
      expect(kinds).toContain(budget ? "provider-budget-exceeded" : "rate-limited");
      await act(async () => reactRoot.render(<MemoryRouter><QueryClientProvider client={queryClient}>
        <DenAuthProvider><PlatformProvider value={platform}><TooltipProvider><MessageListProvider workspaceId={workspaceId} sessionId={sessionId}
          showThinking developerMode={false} displaySuggestions={false} providerConnectedCount={1} dispatchAction={noop} setPrompt={noop}
          onRevertToUserMessage={noop} onEditUserMessage={noop} onMcpReconnect={async () => "connected"} onMcpReopenAuthorization={async () => {}}
          onResumeInterrupted={noop}>
          <MessageList messages={[user, ...messages]} status="ready" />
        </MessageListProvider></TooltipProvider></PlatformProvider></DenAuthProvider>
      </QueryClientProvider></MemoryRouter>));
      const controls = Array.from(container.querySelectorAll("a, button"), node => node.textContent);
      expect(controls).toContain("Change model");
      expect(controls.includes("See usage")).toBe(budget);
      expect(controls.includes("Retry")).toBe(!budget);
      expect(container.textContent).not.toContain("Retrying");
    };
    const client = createClientV2(baseUrl, undefined, { token });
    const sync = { workspaceId, baseUrl, openworkToken: token };
    cleanup.push(__createWorkspaceSessionSyncForTest(sync));
    const run = async () => {
      const created = await call(`${enginePath}/api/session`, { title: "Budget fixture", model: { providerID: provider, id: model } });
      expect(created.status).toBe(200);
      const session: unknown = await created.json();
      if (!record(session) || !record(session.data) || typeof session.data.id !== "string") throw new Error("Missing native session");
      const id = session.data.id;
      const input = { ...sync, visibleSessionId: id };
      cleanup.push(trackWorkspaceSessionSync(input, id));
      const { stream } = await client.event.subscribe(undefined, { signal: streamAbort.signal });
      const raw = await fetch(`${baseUrl}/api/event`, {
        headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" }, signal: streamAbort.signal,
      });
      const nativeRetries = countNativeRetries(raw, id);
      const live = (async () => {
        let scheduled = 0;
        for await (const event of stream) {
          __applySessionSyncEventForTest(input, event);
          if (event.type === "session.status" && record(event.properties) && event.properties.sessionID === id
            && record(event.properties.status) && event.properties.status.type === "retry") scheduled++;
          if (event.type === "session.execution.failed" && record(event.properties) && event.properties.sessionID === id) return scheduled;
        }
        throw new Error("Missing native failure event");
      })();
      cleanup.push(() => { void stream.return(undefined).catch(() => undefined); });
      const prompt = await call(`${enginePath}/api/session/${id}/prompt`, { text: "Test the model" });
      expect(prompt.ok).toBe(true);
      const deadline = new AbortController();
      try {
        const [retries, rawRetries] = await Promise.race([Promise.all([live, nativeRetries]),
          delay(15_000, undefined, { signal: deadline.signal }).then(() => { throw new Error("No native failure before deadline"); })]);
        expect(retries).toBe(rawRetries);
        return { id, retries, messages: queryClient.getQueryData<UIMessage[]>(transcriptKey(workspaceId, id)) ?? [] };
      } finally { deadline.abort(); }
    };
    const budget = await run();
    expect(budget.retries).toBe(0);
    expect(attempts).toBe(1);
    const storedBeforeCard = await until(async () => (await call(`${enginePath}/api/session/${budget.id}/message`)).text(),
      text => text.includes(PROVIDER_BUDGET_ERROR_CODE), "stored budget denial");
    expect(storedBeforeCard.includes("openwork_gateway_quota"), "native quota hook normalized the denial").toBe(true);
    expect(storedBeforeCard.includes("openwork_transport"), "native history retained the signed receipt").toBe(true);
    await card(budget.id, budget.messages, true);
    const readHistory = async () => {
      const response = await client.session.messages({ sessionID: budget.id });
      if (!response.data) throw new Error("Missing native history");
      return { messages: response.data };
    };
    const snapshot = await readHistory();
    await card(budget.id, snapshotToUIMessages(snapshot), true);

    const receipt = storedReceipt(JSON.parse(storedBeforeCard));
    if (!record(receipt) || typeof receipt.url !== "string" || typeof receipt.mac !== "string") throw new Error("Missing stored transport receipt");
    expect(new URL(receipt.url).origin).not.toBe(new URL(direct).origin);
    const verificationPath = `${workspace}/v2-provider-budget-transport/${budget.id}`;
    const scopeProof = createHmac("sha256", identity.token).update(`provider-budget-scope:${receipt.mac}`).digest("hex");
    const proofInput = { receipt, scopeProof };
    expect(await (await call(verificationPath, proofInput)).json()).toMatchObject({ workspaceId, url: receipt.url });
    expect(await (await call(verificationPath, {})).json()).toBeNull();
    expect(await (await call(verificationPath, { ...proofInput, scopeProof: "0".repeat(64) })).json()).toBeNull();
    expect(await (await call(verificationPath, { ...proofInput, receipt: { ...receipt, url: receipt.url.replace(/:\d+\//, `:${gateway.port}/`) } })).json()).toBeNull();
    expect(await (await call(`/workspace/${otherWorkspaceId}/v2-provider-budget-transport/${budget.id}`, proofInput)).json()).toBeNull();

    localStorage.setItem("openwork.den.authToken", "rotated-budget-den-fixture");
    rememberManagedGatewayProviders(readGatewayUsageScope(), [{ ...summary, gatewayBaseUrl: direct }]);
    await card(budget.id, snapshotToUIMessages(await readHistory()), false);
    localStorage.removeItem("openwork.den.authToken");
    await card(budget.id, snapshotToUIMessages(snapshot), false);
    await card(budget.id, snapshotToUIMessages(await readHistory()), false);
    localStorage.setItem("openwork.den.authToken", identity.token);
    rememberManagedGatewayProviders(readGatewayUsageScope(), [{ ...summary, gatewayBaseUrl: direct }]);
    throughput = true;
    attempts = 0;
    const throttle = await run();
    expect(throttle.retries).toBe(1);
    expect(attempts).toBe(2);
    await card(throttle.id, throttle.messages, false);
    expect((await call("/den-session", { ...identity, baseUrl: apiBase, token: "rotated-budget-den-fixture" }, true, "PUT")).status).toBe(204);
    expect(await (await call(verificationPath, proofInput)).json()).toBeNull();
    expect((await call("/den-session", undefined, true, "DELETE")).ok).toBe(true);
    expect(await (await call(verificationPath, proofInput)).json()).toBeNull();
  } finally {
    streamAbort.abort();
    try { for (const close of cleanup.reverse()) await close(); } finally {
      for (const [key, value] of previous) if (value === undefined) delete process.env[key]; else process.env[key] = value;
      await rm(root, { recursive: true, force: true });
    }
  }
}, 120_000);
