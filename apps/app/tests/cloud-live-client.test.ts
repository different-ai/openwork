import { expect, spyOn, test } from "bun:test";
import { createDenClient } from "../src/app/lib/den";

const api = "https://api.example.test";
const orgId = "org-test";
const sessionId = "ses_fixture1";
const cursor = "cursor_1";
const path = `/v1/cloud/chats/${sessionId}/live?cursor=${cursor}`;
const noReply = { cursor, reply: null };
const liveReply = { cursor: "cursor_2", reply: { messageId: "msg_fixture1", text: "Partial reply" } };
const client = () => createDenClient({ baseUrl: "https://den.example.test", apiBaseUrl: api, token: "fixture-session" });

function expectMemberHeaders(init?: { headers?: HeadersInit }) {
  const headers = new Headers(init?.headers);
  expect(headers.get("authorization")).toBe("Bearer fixture-session");
  expect(headers.get("x-openwork-org-id")).toBe(orgId);
  expect(headers.get("x-openwork-legacy-org-id")).toBe(orgId);
}

function waitForAbort(signal?: AbortSignal | null): Promise<Response> {
  return new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

test("requests uncached live updates in the member's org and parses both reply shapes", async () => {
  let sample: typeof noReply | typeof liveReply = noReply;
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    expect(String(url)).toBe(`${api}${path}`);
    expect(init).toMatchObject({ method: "GET", credentials: "include", cache: "no-store", redirect: "error" });
    expect(init?.body).toBeUndefined();
    expectMemberHeaders(init);
    return Response.json(sample);
  });
  try {
    const den = client();
    expect(await den.getCloudChatLiveReply(orgId, sessionId, cursor)).toEqual(noReply);
    sample = liveReply;
    expect(await den.getCloudChatLiveReply(orgId, sessionId, cursor)).toEqual(liveReply);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    fetch.mockRestore();
  }
});

test("rejects invalid request fields before fetch and rejects malformed or redirected responses", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => Response.json({ cursor, reply: { messageId: "msg_fixture1" } }))
    .mockImplementationOnce(async () => Response.redirect("https://other.example.test/"));
  try {
    const den = client();
    await expect(den.getCloudChatLiveReply(orgId, "ses_../fixture", cursor)).rejects.toMatchObject({ name: "ZodError" });
    await expect(den.getCloudChatLiveReply(orgId, sessionId, "cursor&extra=1")).rejects.toMatchObject({ name: "ZodError" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(den.getCloudChatLiveReply(orgId, sessionId, cursor)).rejects.toMatchObject({ name: "ZodError" });
    await expect(den.getCloudChatLiveReply(orgId, sessionId, cursor)).rejects.toMatchObject({ status: 302 });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    fetch.mockRestore();
  }
});

test("cancels a live poll and does not dispatch an already cancelled poll", async () => {
  const fetch = spyOn(globalThis, "fetch").mockImplementation((_url, init) => waitForAbort(init?.signal));
  try {
    const den = client();
    const controller = new AbortController();
    const pending = den.getCloudChatLiveReply(orgId, sessionId, cursor, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect(den.getCloudChatLiveReply(orgId, sessionId, cursor, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});

test("budgets time for the server's five-second hold and aborts a stalled poll at its deadline", async () => {
  const fetch = spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
  const timer = spyOn(globalThis, "setTimeout");
  try {
    const stalled = client().getCloudChatLiveReply(orgId, sessionId, cursor, new AbortController().signal);
    const signal = fetch.mock.calls[0]?.[1]?.signal;
    const [onTimeout, delay] = timer.mock.calls[0]!;
    expect(delay).toBe(17_000);
    expect(signal?.aborted).toBe(false);
    onTimeout();
    await expect(stalled).rejects.toThrow("Request timed out.");
    expect(signal?.aborted).toBe(true);
  } finally {
    timer.mockRestore();
    fetch.mockRestore();
  }
});

test("polls through Desktop's cancellable, redirect-blocked transport", async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const fetch = spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("Unexpected renderer fetch."); });
  try {
    Object.defineProperty(globalThis, "window", { configurable: true, value: {
      location: { origin: "null" },
      __OPENWORK_ELECTRON__: {
        invokeDesktop: (command: string, url: string, init: { headers?: HeadersInit }) => {
          expect(command).toBe("__fetch");
          expect(url).toBe(`${api}${path}`);
          expect(init).toMatchObject({ method: "GET", redirect: "error", cancellable: true, transferId: expect.any(String) });
          expectMemberHeaders(init);
          return { status: 200, headers: [], body: JSON.stringify(liveReply) };
        },
      },
    } });
    expect(await client().getCloudChatLiveReply(orgId, sessionId, cursor)).toEqual(liveReply);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    fetch.mockRestore();
  }
});
