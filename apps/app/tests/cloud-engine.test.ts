import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { expect, jest, spyOn, test } from "bun:test";
import { createDenClient, DenApiError } from "../src/app/lib/den";
import { startSyncStreamLifecycle } from "../src/react-app/domains/session/sync/sync-stream-lifecycle";
import { GATEWAY_QUOTA_ADAPTER, PROVIDER_BUDGET_ERROR_CODE } from "@openwork/types/den/inference";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { desktopStreamFetch } from "../src/app/lib/desktop";
import {
  CLOUD_ENGINE_PATH,
  CloudEngineStreamingUnavailableError,
  cloudEngineBaseUrl,
  cloudEngineFetchFor,
  cloudEngineScope,
  isCloudEngineBaseUrl,
  isCloudEngineScope,
  registerCloudEngine,
} from "../src/react-app/kernel/cloud-engine";

const baseUrl = `https://api.example.test${CLOUD_ENGINE_PATH}`;
const registration = { baseUrl, orgId: "org-a", token: "token-a" };

async function withWindow(run: () => void | Promise<void>) {
  GlobalRegistrator.register({ url: "https://app.example.test/session" });
  try {
    await run();
  } finally {
    Reflect.deleteProperty(window, "__OPENWORK_GATEWAY__");
    Reflect.deleteProperty(window, "__OPENWORK_ELECTRON__");
    await GlobalRegistrator.unregister();
  }
}

test("uses the same-origin /api/den gateway for web requests", async () => {
  await withWindow(() => {
    window.__OPENWORK_GATEWAY__ = { version: 1 };
    expect(cloudEngineBaseUrl({ baseUrl: "https://den.example.test", apiBaseUrl: "https://api.example.test" }))
      .toBe(`https://app.example.test/api/den${CLOUD_ENGINE_PATH}`);
  });
});

test("preserves the configured absolute Den API base and detects cloud engine URLs", () => {
  const url = cloudEngineBaseUrl({ baseUrl: "https://den.example.test", apiBaseUrl: "https://api.example.test/custom/" });
  expect(url).toBe(`https://api.example.test/custom${CLOUD_ENGINE_PATH}`);
  expect(isCloudEngineBaseUrl(`${url}/`)).toBe(true);
  expect(isCloudEngineBaseUrl("https://api.example.test/workspace/local/opencode2")).toBe(false);
  expect(isCloudEngineBaseUrl(`${url}/api/session`)).toBe(false);
});

test("uses an internal organization scope", () => {
  expect(cloudEngineScope("org-a")).toBe("cloud:org-a");
  expect(isCloudEngineScope("cloud:org-a")).toBe(true);
  expect(isCloudEngineScope("cloud:")).toBe(false);
  expect(isCloudEngineScope("/cloud:org-a")).toBe(false);
  expect(isCloudEngineScope(undefined)).toBe(false);
});

test("navigation cancels Cloud catalog reads and a restored page can read again", async () => {
  await withWindow(async () => {
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
    const dispose = registerCloudEngine(registration);
    try {
      const read = cloudEngineFetchFor(baseUrl);
      if (!read) throw new Error("Missing engine");
      const url = `${baseUrl}/api/agent`;
      await read(url);
      const original = fetchSpy.mock.calls[0]?.[1]?.signal;
      expect(original?.aborted).toBe(false);
      window.dispatchEvent(new Event("pagehide"));
      expect(original?.aborted).toBe(true);
      await expect(read(url)).rejects.toMatchObject({ name: "AbortError" });
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event("pageshow"));
      await read(url);
      const restored = fetchSpy.mock.calls[1]?.[1]?.signal;
      expect(restored?.aborted).toBe(false);
      dispose();
      expect(restored?.aborted).toBe(true);
    } finally {
      dispose();
      fetchSpy.mockRestore();
    }
  });
});

test("hosted page navigation cancels Den reads, preserves writes and renews reads on return", async () => {
  await withWindow(async () => {
    window.__OPENWORK_GATEWAY__ = { version: 1 };
    const client = createDenClient({ baseUrl: "https://den.example.test", token: "test-session" });
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ features: { cloudChats: true } }));
    try {
      await client.getDeploymentFeatures();
      await client.reportFeatureUsage("org-a", ["cloudChats"]);
      const [read, write] = fetchSpy.mock.calls.map(call => call[1]?.signal);
      expect(read?.aborted).toBe(false);
      expect(write?.aborted).toBe(false);
      window.dispatchEvent(new Event("beforeunload"));
      expect(read?.aborted).toBe(true);
      expect(write?.aborted).toBe(false);
      await expect(client.getDeploymentFeatures()).rejects.toMatchObject({ name: "AbortError" });
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("pageshow"));
      expect(await client.getDeploymentFeatures()).toEqual({ cloudChats: true });
      expect(fetchSpy.mock.calls[2]?.[1]?.signal?.aborted).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});

test("a canceled browser navigation resumes Cloud reads, but a hidden page waits for pageshow", async () => {
  await withWindow(async () => {
    jest.useFakeTimers();
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response("{}"));
    const dispose = registerCloudEngine(registration);
    try {
      const read = cloudEngineFetchFor(baseUrl)!;
      const url = `${baseUrl}/api/session`;
      await read(url);
      window.dispatchEvent(new Event("beforeunload"));
      expect(fetchSpy.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      await expect(read(url)).rejects.toMatchObject({ name: "AbortError" });
      jest.advanceTimersByTime(2_000);
      await read(url);
      window.dispatchEvent(new Event("beforeunload"));
      window.dispatchEvent(new Event("pagehide"));
      jest.advanceTimersByTime(2_000);
      await expect(read(url)).rejects.toMatchObject({ name: "AbortError" });
      window.dispatchEvent(new Event("pageshow"));
      await read(url);
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
      fetchSpy.mockRestore();
      jest.useRealTimers();
    }
  });
});

test("overrides caller auth and org headers, preserves request data, and disables redirects and caching", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 204 }));
  const dispose = registerCloudEngine(registration);
  try {
    const cloudFetch = cloudEngineFetchFor(`${baseUrl}/`)!;
    const request = new Request(`${baseUrl}/api/session?limit=2`, {
      method: "POST",
      headers: { authorization: "Bearer wrong-token", "x-openwork-org-id": "wrong-org", "content-type": "application/json" },
      body: "{}",
    });
    expect((await cloudFetch(request, { redirect: "follow", cache: "force-cache" })).status).toBe(204);
    const [input, init] = fetchSpy.mock.calls[0]!;
    expect(input).toBe(request);
    expect(init?.redirect).toBe("error");
    expect(init?.cache).toBe("no-store");
    expect(init?.credentials).toBe("omit");
    expect([...new Headers(init?.headers)]).toEqual([
      ["authorization", "Bearer token-a"],
      ["content-type", "application/json"],
      ["x-openwork-org-id", "org-a"],
    ]);
    expect(await request.text()).toBe("{}");
  } finally {
    dispose();
    fetchSpy.mockRestore();
  }
});

test("Cloud reads and event subscription reject with Den's structured error without retrying", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = new URL((input as Request).url).pathname.slice(CLOUD_ENGINE_PATH.length);
    if (path === "/api/model") {
      return Response.json({ error: "no_models_available", message: "No models are available.", retryable: false }, { status: 409 });
    }
    if (path === "/api/agent") return new Response("<html>Gateway unavailable</html>", { status: 503 });
    if (path === "/api/session") {
      return Response.json({ error: "cloud_runtime_unreachable", message: "The Cloud runtime is unreachable." }, { status: 503 });
    }
    if (path === "/api/event") {
      return Response.json({ error: "cloud_runtime_failed", message: "The Cloud runtime could not start.", retryable: true }, { status: 503 });
    }
    if (path === "/api/info") return Response.json({ data: { version: "v2" } });
    throw new Error("Unexpected engine route.");
  });
  const dispose = registerCloudEngine(registration);
  try {
    const client = createClientV2(baseUrl, undefined, {});
    const models = client.provider.list();
    await expect(models).rejects.toBeInstanceOf(DenApiError);
    await expect(models).rejects.toMatchObject({ status: 409, code: "no_models_available", message: "No models are available.", retryable: false });
    await expect(client.app.agents()).rejects.toMatchObject({ status: 503, code: "cloud_engine_request_failed", message: "The Cloud engine could not complete the request." });
    const sessions = client.session.list();
    await expect(sessions).rejects.toMatchObject({ status: 503, code: "cloud_runtime_unreachable", message: "The Cloud runtime is unreachable." });
    await expect(sessions).rejects.not.toHaveProperty("retryable");
    await expect(client.event.subscribe()).rejects.toMatchObject({ status: 503, code: "cloud_runtime_failed", message: "The Cloud runtime could not start.", retryable: true });
    expect(fetchSpy).toHaveBeenCalledTimes(5); // Session listing also probes archive support when no Den client is registered.
  } finally {
    dispose();
    fetchSpy.mockRestore();
  }
});

test("an empty Cloud model list succeeds without fetching defaults or retrying", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: [] }));
  const dispose = registerCloudEngine(registration);
  try {
    const client = createClientV2(baseUrl, undefined, {});
    expect((await client.provider.list()).data).toEqual({ all: [], connected: [], default: {} });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  } finally {
    dispose();
    fetchSpy.mockRestore();
  }
});

test("the stream lifecycle backs off after Cloud HTTP failures and resets after connection", async () => {
  jest.useFakeTimers();
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ error: "cloud_runtime_unreachable", retryable: true }, { status: 503 }));
  const dispose = registerCloudEngine(registration);
  const client = createClientV2(baseUrl, undefined, {});
  let reconnecting = Promise.withResolvers<void>();
  const lifecycle = startSyncStreamLifecycle({
    subscribe: async (signal) => (await client.event.subscribe(undefined, { signal })).stream,
    onEvent: () => {},
    onPhaseChange: (phase) => { if (phase === "reconnecting") reconnecting.resolve(); },
  });
  try {
    await reconnecting.promise;
    for (const [index, delay] of [1_000, 2_000, 4_000, 8_000, 10_000, 10_000].entries()) {
      jest.advanceTimersByTime(delay - 1);
      expect(fetchSpy).toHaveBeenCalledTimes(index + 1);
      reconnecting = Promise.withResolvers<void>();
      jest.advanceTimersByTime(1);
      await reconnecting.promise;
    }
    fetchSpy.mockImplementationOnce(async () => new Response("", { headers: { "content-type": "text/event-stream" } }));
    reconnecting = Promise.withResolvers<void>();
    jest.advanceTimersByTime(10_000);
    await reconnecting.promise;
    jest.advanceTimersByTime(999);
    expect(fetchSpy).toHaveBeenCalledTimes(8);
    reconnecting = Promise.withResolvers<void>();
    jest.advanceTimersByTime(1);
    await reconnecting.promise;
    expect(fetchSpy).toHaveBeenCalledTimes(9);
  } finally {
    lifecycle.dispose();
    dispose();
    fetchSpy.mockRestore();
    jest.useRealTimers();
  }
});

test("refuses foreign origins and paths before calling the transport", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 204 }));
  const dispose = registerCloudEngine(registration);
  try {
    const cloudFetch = cloudEngineFetchFor(baseUrl)!;
    const refused = [
      `https://foreign.example.test${CLOUD_ENGINE_PATH}/api/session`,
      `http://api.example.test${CLOUD_ENGINE_PATH}/api/session`,
      "https://api.example.test/v1/me",
      baseUrl,
      `${baseUrl}/session`,
      `${baseUrl}-other/api/session`,
      `${baseUrl}/../me`,
      `${baseUrl}/..%2f..%2fme`,
    ];
    for (const url of refused) await expect(cloudFetch(url)).rejects.toBeInstanceOf(TypeError);
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    dispose();
    fetchSpy.mockRestore();
  }
});

test("registration replacement and disposal revoke old fetches without removing the replacement", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(null, { status: 204 }));
  const disposeFirst = registerCloudEngine(registration);
  const first = cloudEngineFetchFor(baseUrl)!;
  const disposeSecond = registerCloudEngine({ baseUrl: `${baseUrl}/`, orgId: "org-b", token: "token-b" });
  try {
    const second = cloudEngineFetchFor(baseUrl)!;
    disposeFirst();
    expect(cloudEngineFetchFor(baseUrl)).toBe(second);
    const url = new URL(`${baseUrl}/api/session`);
    await expect(first(url)).rejects.toBeInstanceOf(TypeError);
    await second(url);
    const headers = new Headers(fetchSpy.mock.calls[0]?.[1]?.headers);
    expect(headers.get("Authorization")).toBe("Bearer token-b");
    expect(headers.get("x-openwork-org-id")).toBe("org-b");
    disposeSecond();
    expect(cloudEngineFetchFor(baseUrl)).toBeNull();
    await expect(second(url)).rejects.toBeInstanceOf(TypeError);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  } finally {
    disposeFirst();
    disposeSecond();
    fetchSpy.mockRestore();
  }
});

test("uses the Den desktop main-process fetch bridge", async () => {
  await withWindow(async () => {
    const calls: unknown[][] = [];
    Reflect.set(window, "__OPENWORK_ELECTRON__", {
      invokeDesktop: async (...args: unknown[]) => {
        calls.push(args);
        return { status: 204, headers: [], body: null };
      },
    });
    const dispose = registerCloudEngine(registration);
    try {
      const url = `${baseUrl}/api/session`;
      expect((await cloudEngineFetchFor(baseUrl)!(url)).status).toBe(204);
      expect(calls).toHaveLength(1);
      expect(calls[0]?.slice(0, 2)).toEqual(["__fetch", url]);
      expect(calls[0]?.[2]).toMatchObject({
        redirect: "error",
        headers: { Authorization: "Bearer token-a", "x-openwork-org-id": "org-a" },
      });
      const client = createClientV2(baseUrl, undefined, {});
      await expect(client.event.subscribe()).rejects.toBeInstanceOf(CloudEngineStreamingUnavailableError);
      expect(calls).toHaveLength(1);
    } finally {
      dispose();
    }
  });
});

type OpenFetchStream = NonNullable<NonNullable<Window["__OPENWORK_ELECTRON__"]>["openFetchStream"]>;

function streamFixture() {
  const opened = Promise.withResolvers<Parameters<OpenFetchStream>>();
  const pulls = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let pullCount = 0;
  let cancelCount = 0;
  const open: OpenFetchStream = (...args) => {
    opened.resolve(args);
    return { pull: () => pulls[pullCount++]?.resolve(), cancel: () => { cancelCount += 1; } };
  };
  window.__OPENWORK_ELECTRON__ = { openFetchStream: open };
  return {
    opened: opened.promise,
    pulled: (index: number) => pulls[index]?.promise,
    pullCount: () => pullCount,
    cancelCount: () => cancelCount,
  };
}

const streamUrl = `${baseUrl}/api/event`;
const eventInit = { headers: { accept: "text/event-stream" } };
const streamHeaders = {
  type: "headers",
  status: 200,
  statusText: "OK",
  headers: [["content-type", "text/event-stream"]],
  hasBody: true,
} satisfies Parameters<Parameters<OpenFetchStream>[2]>[0];

test("the renderer builds a streaming Response at headers and pulls one chunk at a time", async () => {
  await withWindow(async () => {
    const fixture = streamFixture();
    const pending = desktopStreamFetch(new Request(streamUrl, eventInit));
    const [url, init, notify] = await fixture.opened;
    expect(url).toBe(streamUrl);
    expect(init).toEqual({ method: "GET", ...eventInit });
    notify(streamHeaders);
    const response = await pending;
    expect(response).toBeInstanceOf(Response);
    expect(response.status).toBe(200);
    expect(response.statusText).toBe("OK");
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    expect(fixture.pullCount()).toBe(0);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Expected a stream body.");
    const first = reader.read();
    const second = reader.read();
    await fixture.pulled(0);
    expect(fixture.pullCount()).toBe(1);
    const bytes = Uint8Array.of(0, 1, 255);
    notify({ type: "chunk", bytes });
    expect(await first).toEqual({ done: false, value: bytes });
    await fixture.pulled(1);
    notify({ type: "chunk", bytes });
    expect(await second).toEqual({ done: false, value: bytes });
    const end = reader.read();
    await fixture.pulled(2);
    notify({ type: "end" });
    expect(await end).toEqual({ done: true, value: undefined });
    expect(fixture.cancelCount()).toBe(1);
  });
});

test("the renderer aborts pending headers and cancels upstream when body consumption stops", async () => {
  await withWindow(async () => {
    const fixture = streamFixture();
    const caller = new AbortController();
    const pending = desktopStreamFetch(streamUrl, { ...eventInit, signal: caller.signal });
    await fixture.opened;
    const reason = new Error("fixture caller cancelled");
    caller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(fixture.cancelCount()).toBe(1);
    await expect(desktopStreamFetch(streamUrl, { ...eventInit, signal: caller.signal })).rejects.toBe(reason);
    expect(fixture.cancelCount()).toBe(1);

    const nextFixture = streamFixture();
    const nextCaller = new AbortController();
    const next = desktopStreamFetch(streamUrl, { ...eventInit, signal: nextCaller.signal });
    const [, , notify] = await nextFixture.opened;
    notify(streamHeaders);
    const response = await next;
    await response.body?.cancel();
    nextCaller.abort();
    expect(nextFixture.cancelCount()).toBe(1);
  });
});

test("the renderer reports transport errors before and after headers and preserves bodyless status", async () => {
  await withWindow(async () => {
    const fixture = streamFixture();
    const pending = desktopStreamFetch(streamUrl, eventInit);
    const [, , notify] = await fixture.opened;
    notify({ type: "error", message: "fixture connection refused" });
    await expect(pending).rejects.toThrow("fixture connection refused");

    const interrupted = streamFixture();
    const fetching = desktopStreamFetch(streamUrl, eventInit);
    const [, , publish] = await interrupted.opened;
    publish(streamHeaders);
    const reading = (await fetching).text();
    await interrupted.pulled(0);
    publish({ type: "error", message: "fixture disconnected" });
    await expect(reading).rejects.toThrow("fixture disconnected");
    expect(interrupted.cancelCount()).toBe(1);

    const empty = streamFixture();
    const fetchingEmpty = desktopStreamFetch(streamUrl, eventInit);
    const [, , publishEmpty] = await empty.opened;
    publishEmpty({ ...streamHeaders, status: 204, statusText: "No Content", headers: [], hasBody: false });
    const response = await fetchingEmpty;
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });
});

test("the desktop cloud engine confines SSE to Den, uses the streaming bridge, and aborts it on disposal", async () => {
  await withWindow(async () => {
    const fixture = streamFixture();
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("Unexpected renderer fetch"); });
    const dispose = registerCloudEngine(registration);
    try {
      const cloudFetch = cloudEngineFetchFor(baseUrl);
      if (!cloudFetch) throw new Error("Expected the Cloud engine transport.");
      await expect(cloudFetch("https://foreign.example.test/api/event", eventInit)).rejects.toThrow("outside the cloud engine API");
      const fetching = cloudFetch(streamUrl, { headers: {
        accept: "application/json, text/event-stream", authorization: "wrong", "x-openwork-org-id": "wrong",
      }, redirect: "follow" });
      const [url, init, publish] = await fixture.opened;
      expect(url).toBe(streamUrl);
      expect(init.method).toBe("GET");
      const headers = new Headers(init.headers);
      expect(headers.get("accept")).toBe("application/json, text/event-stream");
      expect(headers.get("authorization")).toBe("Bearer token-a");
      expect(headers.get("x-openwork-org-id")).toBe("org-a");
      publish(streamHeaders);
      const reading = (await fetching).text();
      await fixture.pulled(0);
      dispose();
      await expect(reading).rejects.toHaveProperty("name", "AbortError");
      expect(fixture.cancelCount()).toBe(1);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      dispose();
      fetchSpy.mockRestore();
    }
  });
});

test("a cloud V2 client streams events and never leaves the cloud engine API", async () => {
  await withWindow(async () => {
    window.__OPENWORK_GATEWAY__ = { version: 1 };
    const url = cloudEngineBaseUrl({ baseUrl: "https://den.example.test" });
    const sessionID = "ses_fixture";
    const providerId = "provider_fixture";
    const error = { statusCode: 429, responseBody: JSON.stringify({
      error: { code: PROVIDER_BUDGET_ERROR_CODE, source: "openwork_gateway", type: "usage_limit_error", adapter: GATEWAY_QUOTA_ADAPTER, provider_id: providerId },
      openwork_transport: { providerId, mac: "f".repeat(64), nonce: "1".repeat(24), url: "http://127.0.0.1:1111/api" },
    }) };
    const dispose = registerCloudEngine({ ...registration, baseUrl: url });
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const requestUrl = input instanceof Request ? input.url : String(input);
      expect(requestUrl.startsWith(`${url}/api/`)).toBe(true);
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer token-a");
      expect(headers.get("x-openwork-org-id")).toBe("org-a");
      if (requestUrl.endsWith("/api/event")) {
        expect(headers.get("accept")).toBe("text/event-stream");
        const body = new ReadableStream<Uint8Array>({ start(controller) {
          const event = { type: "session.execution.failed", data: { sessionID, error } };
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        } });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }
      if (requestUrl.endsWith("/api/integration")) return Response.json({ data: [{ id: providerId, methods: [], connections: [] }] });
      if (requestUrl.endsWith("/message/msg_fixture")) return Response.json({ data: { id: "msg_fixture", role: "assistant", error } });
      throw new Error(`Unexpected request: ${requestUrl}`);
    });
    try {
      const client = createClientV2(url, undefined, { token: "not-the-den-token" });
      const target = client.forProviderWorkspace("unrelated-workspace");
      expect(target?.baseUrl).toBe(url);
      expect(target?.client).toBe(client);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(await target?.integration.list()).toMatchObject({ data: [{ id: providerId }] });
      const message = await client.session.message({ sessionID, messageID: "msg_fixture" });
      expect(message.data?.info).toMatchObject({ error: { data: { statusCode: 429 } } });
      await expect(client.path.get({}, { throwOnError: true })).rejects.toThrow("outside the cloud engine API");
      const { stream } = await client.event.subscribe();
      try {
        expect((await stream.next()).value).toMatchObject({ type: "server.heartbeat" });
        expect((await stream.next()).value).toMatchObject({ type: "session.execution.failed", properties: { sessionID } });
        const signal = fetchSpy.mock.calls[2]?.[1]?.signal;
        expect(signal?.aborted).toBe(false);
        dispose();
        expect(signal?.aborted).toBe(true);
      } finally {
        await stream.return(undefined);
      }
      expect(fetchSpy).toHaveBeenCalledTimes(3);
    } finally {
      dispose();
      fetchSpy.mockRestore();
    }
  });
});

test("a cloud V2 client cannot use missing or replacement registrations", async () => {
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ data: [] }));
  const missing = createClientV2(baseUrl, undefined, { token: "wrong-token" });
  const dispose = registerCloudEngine(registration);
  const client = createClientV2(baseUrl, undefined, {});
  const disposeReplacement = registerCloudEngine({ ...registration, orgId: "org-b", token: "token-b" });
  try {
    const address = { sessionID: "ses_fixture", messageID: "msg_fixture" };
    await expect(missing.session.message(address)).rejects.toThrow("not registered");
    await expect(client.session.message(address)).rejects.toThrow("no longer active");
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    dispose();
    disposeReplacement();
    fetchSpy.mockRestore();
  }
});
