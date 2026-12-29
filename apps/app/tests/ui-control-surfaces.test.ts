import { expect, test } from "bun:test";
import { createOpenworkServerClient, type OpenworkUiControlRegistration, type OpenworkUiControlRequest } from "../src/app/lib/openwork-server";
import { sameUiControlConnection, serveModuleUiSurface } from "../src/react-app/shell/control/use-ui-control-mailbox";
import type { ResolvedOpenworkConnection } from "../src/react-app/shell/openwork-connection";

const registration: OpenworkUiControlRegistration = { workspaceId: "workspace", scope: "local" };
const surface = { surfaceId: crypto.randomUUID(), epoch: crypto.randomUUID(), lease: crypto.randomUUID() };
const connection: ResolvedOpenworkConnection = {
  source: "stored-settings", normalizedBaseUrl: "http://127.0.0.1", resolvedToken: crypto.randomUUID(),
  resolvedHostToken: crypto.randomUUID(), hostInfo: null,
};
const item: OpenworkUiControlRequest = { id: crypto.randomUUID(), createdAt: Date.now(), kind: "query", input: { id: "modules.ui.inspect" } };
const result = {
  ok: true, id: "modules.ui.inspect", effects: { data: "read", ui: "none", external: false },
  result: { revision: "r1", tree: { id: "app" }, state: { workspaceId: "workspace" } },
} as const;

function fixture() {
  const controller = new AbortController();
  let active = true;
  const state = {
    next: { ...connection }, identity: 1, runs: 0, closes: 0, replies: [] as unknown[], polls: 0,
    onPoll: () => {}, onRun: async () => {}, pending: item, fail: "none",
  };
  const client: Parameters<typeof serveModuleUiSurface>[0] = {
    async registerUiControlSurface(scope, signal) {
      expect(scope).toEqual(registration);
      expect(signal).toBe(controller.signal);
      return surface;
    },
    async listUiControlPending(options) {
      expect(options).toEqual({ surface, wait: true, signal: controller.signal });
      state.polls++;
      state.onPoll();
      return { items: [state.pending] };
    },
    async closeUiControlSurface(lease) {
      expect(lease).toEqual(surface);
      state.closes++;
      return { ok: true };
    },
    async replyUiControl(id, answer, options) {
      expect(id).toBe(item.id);
      expect(options).toEqual({ surface, signal: controller.signal });
      state.replies.push(answer);
      active = false;
      return { ok: true };
    },
  };
  const run = () => serveModuleUiSurface(
    client, registration, controller.signal,
    async () => active && state.identity === 1 && sameUiControlConnection(connection, state.next),
    () => ({
      async query() {
        state.runs++;
        await state.onRun();
        if (state.fail === "throw") throw new Error("sensitive diagnostic");
        if (state.fail === "returned") return { ok: false, id: "modules.ui.inspect", code: "failed", error: "sensitive diagnostic" };
        return result;
      },
      async command(request) {
        state.runs++;
        await state.onRun();
        return { ...result, id: request.id };
      },
    }),
  );
  return { state, run, controller };
}

test("a registered surface sends the host result with its own lease, then closes once", async () => {
  const { state, run } = fixture();
  await run();
  expect(state.replies).toEqual([result]);
  expect(state.closes).toBe(1);
});

test("individual module commands keep their action id on a registered surface", async () => {
  const { state, run } = fixture();
  const id = "module.notes.write.composer.button";
  state.pending = { ...item, kind: "command", input: { id } };
  await run();
  expect(state.runs).toBe(1);
  expect(state.replies).toEqual([{ ...result, id }]);
});

test("a changed account after the long poll prevents dispatch", async () => {
  const { state, run } = fixture();
  state.onPoll = () => { state.identity++; };
  await run();
  expect(state.runs).toBe(0);
  expect(state.replies).toEqual([]);
  expect(state.closes).toBe(1);
});

test("a visit ending during an action closes immediately, with no stale reply", async () => {
  const { state, controller, run } = fixture();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  state.onRun = () => { started.resolve(); return finish.promise; };
  const request = run();
  await started.promise;
  controller.abort();
  expect(state.closes).toBe(1);
  finish.resolve();
  await request;
  expect(state.replies).toEqual([]);
  expect(state.closes).toBe(1);
});

for (const key of ["normalizedBaseUrl", "resolvedToken", "resolvedHostToken", "source", "identity"] as const) {
  test("a change to " + key + " during inspection discards its reply", async () => {
    const { state, run } = fixture();
    state.onRun = async () => {
      if (key === "identity") state.identity++;
      else if (key === "source") state.next.source = "desktop-runtime";
      else state.next[key] += "-new";
    };
    await run();
    expect(state.runs).toBe(1);
    expect(state.replies).toEqual([]);
    expect(state.closes).toBe(1);
  });
}

test("legacy actions received through the module endpoint are never executed", async () => {
  const { state, run } = fixture();
  state.pending = { ...item, input: { id: "session.read" } };
  await run();
  expect(state.runs).toBe(0);
  expect(state.replies).toEqual([]);
});

for (const failure of ["throw", "returned"]) {
  test("the browser scrubs " + failure + " failures before posting", async () => {
    const { state, run } = fixture();
    state.fail = failure;
    await run();
    expect(state.replies).toHaveLength(1);
    expect(state.replies[0]).toMatchObject({ ok: false, id: "modules.ui.inspect", code: "failed" });
    expect(JSON.stringify(state.replies)).not.toContain("sensitive diagnostic");
  });
}

test("the real HTTP client never puts lease credentials in URLs or sends host credentials to surface routes", async () => {
  const requests: Request[] = [];
  const original = globalThis.fetch;
  Object.assign(globalThis, { fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    return Response.json(request.url.endsWith("/surfaces") ? surface : { ok: true, items: [] });
  } });
  try {
    const client = createOpenworkServerClient({
      baseUrl: connection.normalizedBaseUrl, token: connection.resolvedToken, hostToken: connection.resolvedHostToken,
    });
    const signal = new AbortController().signal;
    expect(await client.registerUiControlSurface(registration, signal)).toEqual(surface);
    await client.listUiControlPending({ surface, wait: true, signal });
    await client.replyUiControl(item.id, result, { surface, signal });
    await client.closeUiControlSurface(surface);
    expect(requests.map(request => request.url.split("/ui-control/")[1])).toEqual([
      "surfaces", "surfaces/pending?wait=1", item.id + "/reply", "surfaces/close",
    ]);
    for (const request of requests) {
      expect(request.method).toBe("POST");
      expect(request.redirect).toBe("error");
      expect(request.headers.get("authorization")).toBe("Bearer " + connection.resolvedToken);
      expect(request.headers.has("x-openwork-host-token")).toBe(false);
    }
    expect(await requests[0].json()).toEqual(registration);
    expect(await requests[1].json()).toEqual(surface);
    expect(await requests[2].json()).toEqual({ surface, result });
    expect(await requests[3].json()).toEqual(surface);
  } finally { globalThis.fetch = original; }
});
