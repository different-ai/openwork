import { afterEach, expect, test } from "bun:test";
import { desktopFetch, desktopFetchAgentContextDiagnostics } from "../src/app/lib/desktop";
import type { DesktopFetchInit, DesktopFetchResult } from "../src/app/lib/desktop-types";
import { createOpenworkServerClient } from "../src/app/lib/openwork-server";

const baseUrl = "https://workspace.example.test";
const bytes = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80);
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

function mockFetch(reply: (url: string, init: DesktopFetchInit) => DesktopFetchResult | Promise<DesktopFetchResult>) {
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    __OPENWORK_ELECTRON__: {
      async invokeDesktop(command: string, url: string, init: DesktopFetchInit) {
        expect(command).toBe("__fetch");
        return structuredClone(await reply(url, structuredClone(init)));
      },
    },
  } });
}

function ok(body: DesktopFetchResult["body"], headers: DesktopFetchResult["headers"] = []): DesktopFetchResult {
  return { status: 200, statusText: "OK", headers, body };
}

test.each([bytes, bytes.buffer])("desktopFetch preserves binary bytes in arrayBuffer and blob", async (body) => {
  mockFetch(() => ok(body, [["content-type", "image/png"]]));
  const response = await desktopFetch(baseUrl);
  expect(new Uint8Array(await response.clone().arrayBuffer())).toEqual(bytes);
  const blob = await response.blob();
  expect(blob.type).toBe("image/png");
  expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
});

test("desktopFetch passes only the bytes in the typed array's view", async () => {
  const framed = Uint8Array.of(0, ...bytes, 0);
  mockFetch(() => ok(framed.subarray(1, -1)));
  expect(new Uint8Array(await (await desktopFetch(baseUrl)).arrayBuffer())).toEqual(bytes);
});

test("desktopFetch decodes UTF-8 text and JSON and accepts legacy diagnostics strings", async () => {
  const payload = { message: "résumé ☕" };
  const text = JSON.stringify(payload);
  mockFetch(() => ok(new TextEncoder().encode(text), [["content-type", "application/json"]]));
  const response = await desktopFetch(baseUrl);
  expect(await response.clone().text()).toBe(text);
  expect(await response.json()).toEqual(payload);

  const deadlineAtMs = Date.now() + 5_000;
  mockFetch((_url, init) => {
    expect(init.agentContextDiagnostics).toEqual({ deadlineAtMs });
    return ok(text);
  });
  expect(await (await desktopFetchAgentContextDiagnostics(baseUrl, {}, deadlineAtMs)).json()).toEqual(payload);
});

test.each([204, 205, 304])("desktopFetch reconstructs %i without a body, even with legacy IPC payloads", async (status) => {
  for (const body of [null, "", new Uint8Array()]) {
    mockFetch(() => ({ status, statusText: "", headers: [], body }));
    const response = await desktopFetch(baseUrl);
    expect(response.status).toBe(status);
    expect(response.body).toBeNull();
    expect(await response.text()).toBe("");
  }
});

test("downloadWorkspaceFile returns original bytes and metadata through remote desktop IPC", async () => {
  mockFetch((url, init) => {
    expect(url).toBe(`${baseUrl}/workspace/ws%20fixture/files/raw?path=images%2Fcaf%C3%A9.png&session=ses_fixture&fileScope=conversation`);
    expect(init).toMatchObject({ method: "GET", headers: {
      authorization: "Bearer fixture-token",
      "x-openwork-host-token": "fixture-host-token",
    } });
    return ok(bytes, [["content-type", "image/png"], ["content-disposition", "attachment; filename*=UTF-8''caf%C3%A9.png"]]);
  });
  const client = createOpenworkServerClient({ baseUrl, token: "fixture-token", hostToken: "fixture-host-token" });
  const result = await client.downloadWorkspaceFile("ws fixture", "images/café.png", { sessionId: "ses_fixture", fileScope: "conversation" });
  expect(result.filename).toBe("café.png");
  expect(result.contentType).toBe("image/png");
  expect(new Uint8Array(result.data)).toEqual(bytes);
});

test.each([bytes, bytes.buffer, new Blob([bytes], { type: "image/png" })])("desktopFetch forwards non-string request bodies byte-for-byte", async (body) => {
  mockFetch((_url, init) => {
    expect(init.body).toEqual(bytes);
    if (body instanceof Blob) expect(init.headers?.["content-type"]).toBe("image/png");
    return ok(null);
  });
  await desktopFetch(baseUrl, { method: "POST", body });
});

test("body encoding preserves caller headers even when Request filters them", async () => {
  const OriginalRequest = globalThis.Request;
  class RequestWithBrowserHeaderGuard extends OriginalRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      const headers = new Headers(init?.headers);
      headers.delete("cookie");
      headers.delete("sec-fixture");
      super(input, { ...init, headers });
    }
  }
  globalThis.Request = RequestWithBrowserHeaderGuard;
  try {
    const headers = { Cookie: "fixture=1", "Sec-Fixture": "guarded", "X-Workspace": "fixture" };
    const blob = new Blob([bytes], { type: "image/png" });
    const form = new FormData();
    form.set("path", "images/fixture.png");

    mockFetch((_url, init) => {
      expect(init.headers).toEqual({
        cookie: "fixture=1", "sec-fixture": "guarded", "x-workspace": "fixture", "content-type": "image/png",
      });
      expect(init.body).toEqual(bytes);
      return ok(null);
    });
    await desktopFetch(baseUrl, { method: "POST", headers, body: blob });

    mockFetch(async (_url, init) => {
      expect(init.headers).toEqual({
        cookie: "fixture=1", "sec-fixture": "guarded", "x-workspace": "fixture",
        "content-type": expect.stringMatching(/^multipart\/form-data; boundary=.+/),
      });
      const decoded = await new Response(init.body, { headers: init.headers }).formData();
      expect(decoded.get("path")).toBe("images/fixture.png");
      return ok(null);
    });
    await desktopFetch(baseUrl, { method: "POST", headers, body: form });
  } finally {
    globalThis.Request = OriginalRequest;
  }
});

test.each(["application/octet-stream", ""])("desktopFetch keeps caller-supplied mixed-case Content-Type (%j)", async (contentType) => {
  mockFetch((_url, init) => {
    expect(init.headers).toEqual({ "content-type": contentType });
    expect(init.body).toEqual(bytes);
    return ok(null);
  });
  await desktopFetch(baseUrl, { method: "POST", headers: { "CoNtEnT-TyPe": contentType }, body: new Blob([bytes], { type: "image/png" }) });
});

test("desktopFetch serializes binary Request bodies without consuming the original", async () => {
  const request = new Request(baseUrl, { method: "POST", body: bytes });
  mockFetch((_url, init) => {
    expect(init.body).toEqual(bytes);
    return ok(null);
  });
  await desktopFetch(request);
  expect(request.bodyUsed).toBe(false);
});

test("remote inbox upload forwards File and multipart fallback with their matching headers", async () => {
  const file = new File([bytes], "fixture.png", { type: "image/png" });
  const client = createOpenworkServerClient({ baseUrl });
  const uploadUrl = `${baseUrl}/workspace/ws_fixture/inbox`;
  const calls: string[] = [];
  mockFetch(async (url, init) => {
    calls.push(url);
    expect(init.method).toBe("POST");
    if (url.endsWith("?path=images%2Ffixture.png")) {
      expect(init.headers?.["content-type"]).toBe("application/octet-stream");
      expect(init.body).toEqual(bytes);
      return { status: 400, statusText: "Bad Request", headers: [], body: new TextEncoder().encode("Expected multipart/form-data") };
    }
    expect(init.headers?.["content-type"]).toMatch(/^multipart\/form-data; boundary=.+/);
    const form = await new Response(init.body, { headers: init.headers }).formData();
    expect(form.get("path")).toBe("images/fixture.png");
    const uploaded = form.get("file");
    if (!(uploaded instanceof File)) throw new Error("Expected multipart file");
    expect(uploaded.name).toBe("fixture.png");
    expect(new Uint8Array(await uploaded.arrayBuffer())).toEqual(bytes);
    return ok(new TextEncoder().encode(JSON.stringify({ path: "images/fixture.png", bytes: bytes.length })));
  });
  expect(await client.uploadInbox("ws_fixture", file, { path: "images/fixture.png" })).toEqual({
    ok: true, path: "images/fixture.png", bytes: bytes.length,
  });
  expect(calls).toEqual([`${uploadUrl}?path=images%2Ffixture.png`, uploadUrl]);
});
