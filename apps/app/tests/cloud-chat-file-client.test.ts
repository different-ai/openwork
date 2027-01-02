import { CLOUD_CHAT_MAX_FILE_BYTES } from "@openwork/types/den/remote-sessions";
import { expect, spyOn, test } from "bun:test";
import { createDenClient } from "../src/app/lib/den";
import { isCloudCatalogOutage } from "../src/react-app/kernel/cloud-catalog-state";

const api = "https://api.example.test";
const client = () => createDenClient({ baseUrl: "https://den.example.test", apiBaseUrl: api, token: "fixture-session" });

function expectMemberHeaders(init?: RequestInit) {
  const headers = new Headers(init?.headers);
  expect(headers.get("authorization")).toBe("Bearer fixture-session");
  expect(headers.get("x-openwork-org-id")).toBe("org-test");
  expect(headers.get("x-openwork-legacy-org-id")).toBe("org-test");
}

test("loads only the authorized Cloud composer options and rejects malformed data", async () => {
  const composer = { modelId: "test/model", agents: ["build", "plan"] };
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    expect(String(url)).toBe(`${api}/v1/cloud/chats/composer`);
    expect(init).toMatchObject({ method: "GET", credentials: "include", cache: "no-store", redirect: "error" });
    expectMemberHeaders(init);
    return Response.json(composer);
  });
  try {
    expect(await client().getCloudChatComposer("org-test")).toEqual(composer);
    composer.agents.push("other");
    await expect(client().getCloudChatComposer("org-test")).rejects.toBeDefined();
  } finally {
    fetch.mockRestore();
  }
});

test("only an explicitly temporary catalog error can use the saved chat model", async () => {
  const fetch = spyOn(globalThis, "fetch");
  try {
    for (const [status, error, retryable, allow] of [
      [503, "cloud_catalog_unavailable", true, true],
      [503, "cloud_catalog_unavailable", false, false],
      [503, "cloud_catalog_unavailable", undefined, false],
      [503, "cloud_model_not_configured", false, false],
      [403, "cloud_catalog_unavailable", true, false],
      [409, "no_models_available", false, false],
      [503, "cloud_runtime_unreachable", true, false],
    ] as const) {
      fetch.mockResolvedValueOnce(Response.json({ error, retryable }, { status }));
      const failed = await client().getCloudChatComposer("org-test").catch(cause => cause);
      expect(failed).toMatchObject({ status, code: error });
      expect(failed.retryable).toBe(retryable);
      expect(isCloudCatalogOutage(failed)).toBe(allow);
    }
  } finally {
    fetch.mockRestore();
  }
});

test("downloads the exact Cloud attachment as binary with no query or redirect", async () => {
  const bytes = new Uint8Array([0, 255, 128, 65]);
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    expect(String(url)).toBe(`${api}/v1/cloud/chats/ses%2Ftest/messages/msg%3Ftest%23key/files/0`);
    expect(init).toMatchObject({ method: "GET", credentials: "include", cache: "no-store", redirect: "error" });
    expect(init?.body).toBeUndefined();
    expectMemberHeaders(init);
    return new Response(bytes, { headers: { "content-type": "application/octet-stream" } });
  });
  try {
    const blob = await client().downloadCloudChatFile("org-test", "ses/test", "msg?test#key", 0);
    expect(blob.type).toBe("application/octet-stream");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
  } finally {
    fetch.mockRestore();
  }
});

test("reads a Cloud chat file's bytes with a JSON request, and says what the server said when it refuses", async () => {
  const bytes = new Uint8Array([0x50, 0x4b, 3, 4, 0, 255, 128]);
  const input = { path: "deck/q3.pptx", revision: "rev_one" };
  const type = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  const fetch = spyOn(globalThis, "fetch")
    .mockImplementationOnce(async (url, init) => {
      expect(String(url)).toBe(`${api}/v1/cloud/chats/ses%2Ftest/computer/file/bytes`);
      expect(init).toMatchObject({ method: "POST", credentials: "include", cache: "no-store", redirect: "error", body: JSON.stringify(input) });
      expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
      expectMemberHeaders(init);
      return new Response(bytes, { headers: { "content-type": type } });
    })
    .mockImplementationOnce(async () => Response.json({ error: "file_too_large", message: "This file is too large to open here. Files up to 12 MB can be opened." }, { status: 409 }))
    .mockImplementationOnce(async () => new Response("private error body", { status: 503 }));
  try {
    const den = client();
    const file = await den.readCloudChatFileBytes("org-test", "ses/test", input);
    expect([new Uint8Array(file.data), file.contentType]).toEqual([bytes, type]);
    await expect(den.readCloudChatFileBytes("org-test", "ses-test", input)).rejects.toMatchObject({
      status: 409, code: "file_too_large", message: "This file is too large to open here. Files up to 12 MB can be opened.",
    });
    await expect(den.readCloudChatFileBytes("org-test", "ses-test", input)).rejects.toMatchObject({ status: 503, code: "request_failed", message: "Request failed with 503." });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(den.readCloudChatFileBytes("org-test", "ses-test", input, cancelled.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledTimes(3);
  } finally {
    fetch.mockRestore();
  }
});

test("rejects invalid, cancelled, redirected, and unauthorized downloads", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => Response.redirect("https://other.example.test/attachment"))
    .mockImplementation(async () => new Response("private error body", { status: 403 }));
  try {
    const den = client();
    await expect(den.downloadCloudChatFile("org-test", "..", "msg-test", 0)).rejects.toMatchObject({ status: 400 });
    await expect(den.downloadCloudChatFile("org-test", "ses-test", "msg-test", 1.1)).rejects.toMatchObject({ status: 400 });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(den.downloadCloudChatFile("org-test", "ses-test", "msg-test", 0, cancelled.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(den.downloadCloudChatFile("org-test", "ses-test", "msg-test", 0)).rejects.toMatchObject({ status: 302 });
    await expect(den.downloadCloudChatFile("org-test", "ses-test", "msg-test", 0)).rejects.toMatchObject({ status: 403, message: "Request failed with 403." });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    fetch.mockRestore();
  }
});

test("uses the desktop transport for a cancellable attachment send and binary download without redirects", async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const input = { cloudChat: true, files: [{ name: "test.txt", mime: "text/plain", data: "aGk=" }] };
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("Unexpected renderer fetch."); });
  const invokeDesktop = (command: string, url: string, init: { method: string; body?: string; redirect?: string; cancellable?: boolean; transferId?: string; headers?: HeadersInit }) => {
    expect(command).toBe("__fetch");
    expect(init).toMatchObject({ redirect: "error", cancellable: true, transferId: expect.any(String) });
    expectMemberHeaders(init);
    if (init.method === "POST") {
      expect(url).toBe(`${api}/v1/remote-sessions/send`);
      expect(init.body).toBe(JSON.stringify(input));
      return { status: 200, headers: [], body: "true" };
    }
    expect(url).toBe(`${api}/v1/cloud/chats/ses-test/messages/msg-test/files/0`);
    return { status: 200, headers: [["content-type", "text/plain"]], body: new TextEncoder().encode("hi") };
  };
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "null" }, __OPENWORK_ELECTRON__: { invokeDesktop } } });
    const den = client();
    expect(await den.remoteSessionAction("org-test", "send", input)).toBe(true);
    expect(await (await den.downloadCloudChatFile("org-test", "ses-test", "msg-test", 0)).text()).toBe("hi");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    fetch.mockRestore();
  }
});

test("sends a near-limit Cloud attachment with the turn in one POST and keeps text-only sends unchanged", async () => {
  const data = "AAEC".repeat(Math.floor(CLOUD_CHAT_MAX_FILE_BYTES / 3));
  const turn = {
    cloudChat: true, sessionId: "ses-test", messageId: "msg-test", expectedBindingRevision: null,
    prompt: "Read the attachment", agent: "plan", model: { providerId: "openwork", modelId: "test/model" },
  };
  const withFile = { ...turn, files: [{ name: "test.bin", mime: "application/octet-stream", data }] };
  const receipt = { state: "accepted", sessionId: turn.sessionId, messageId: turn.messageId };
  const fetch = spyOn(globalThis, "fetch").mockImplementationOnce(async (url, init) => {
    expect(String(url)).toBe(`${api}/v1/remote-sessions/send`);
    expect(init).toMatchObject({ method: "POST", cache: "no-store", redirect: "error" });
    expectMemberHeaders(init);
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(init?.body === JSON.stringify(withFile)).toBe(true);
    return Response.json(receipt);
  }).mockImplementationOnce(async (url, init) => {
    expect(String(url)).toBe(`${api}/v1/remote-sessions/send`);
    expect(init?.body).toBe(JSON.stringify(turn));
    expect(init?.redirect).toBeUndefined();
    return Response.json(receipt);
  });
  try {
    expect(await client().remoteSessionAction("org-test", "send", withFile)).toEqual(receipt);
    expect(await client().remoteSessionAction("org-test", "send", turn)).toEqual(receipt);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    fetch.mockRestore();
  }
});
