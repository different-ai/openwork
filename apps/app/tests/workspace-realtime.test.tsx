import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import type { QueryClient as Client } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";

import { workspaceRead, workspaceProtocol, type Workspace, type LiveRead } from "@openwork/types/extension-workspace";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { QueryClient, QueryClientProvider, onlineManager } = await import("@tanstack/react-query");
const { workspaceHooks } = await import("../src/react-app/kernel/modules/workspace-hooks");
const { createRoot } = await import("react-dom/client");
const priorOnline = onlineManager.isOnline();
const priorSocket = globalThis.WebSocket;
const priorAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
const memberId = "om_01j00000000000000000000000";
const id = crypto.randomUUID();
const note = { id: crypto.randomUUID(), revision: 2, by: memberId, data: { text: "First" }, collection: "notes", origin: "member" };
const layout = "b".repeat(64);
const example = { v: 1, url: "ws://127.0.0.1:8799/v1/workspace", proof: "fixture.only" };
const snapshot = {
  id, name: "Review", revision: 2, role: "editor", members: [{ memberId, name: "Editor", role: "editor" }],
  rows: [note], turns: [], pending: null, guests: [], externalSharing: false,
};
const payload = { kind: "sync", snapshot, revision: 2, cursor: "a".repeat(64), online: [memberId], live: example, layout };
const sockets: Socket[] = [];
class Socket extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  protocol = workspaceProtocol;
  sent: string[] = [];
  constructor(readonly url: string, readonly protocols: string[]) {
    super();
    sockets.push(this);
  }
  send(message: string) { this.sent.push(message); }
  close() { this.readyState = 3; this.dispatchEvent(new Event("close")); }
  check(challenge = crypto.randomUUID()) {
    act(() => { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ v: 1, type: "check", challenge }) })); });
    return challenge;
  }
}
let root: Root;
let cache: Client;
let lifetime: AbortController;
let page: Workspace;
let rows: readonly { data: { text: string } }[];
let reads: (LiveRead | undefined)[];
let present: readonly string[];
let answer: (live?: LiveRead) => Response | Promise<Response>;
let replaced: boolean;
function open() {
  const hooks = workspaceHooks({
    memberId, permissions: ["workspace.read", "workspace.write", "workspace.presence"], current: () => !lifetime.signal.aborted && !replaced,
    superseded: () => replaced,
    source: { id: "shared", name: "Shared", signal: lifetime.signal },
    async send(body) {
      const { live } = workspaceRead.parse(JSON.parse(body));
      reads.push(live);
      return answer(live);
    },
  });
  function Page() {
    page = hooks.useWorkspace(id);
    rows = hooks.useCollection(page, "notes", (data): data is { text: string } => typeof data.text === "string").rows;
    present = hooks.usePresence(page).map(person => person.memberId);
    return null;
  }
  return (pair = true) => act(async () => {
    root.render(<QueryClientProvider client={cache}><Page />{pair && <Page />}</QueryClientProvider>);
  });
}
async function tick(ms = 15) {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
}

beforeEach(() => {
  Reflect.set(globalThis, "WebSocket", Socket);
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  sockets.length = 0;
  lifetime = new AbortController();
  root = createRoot(document.createElement("div"));
  cache = new QueryClient();
  reads = [];
  replaced = false;
  answer = () => Response.json(payload);
});
afterEach(async () => {
  await act(async () => root.unmount());
  lifetime.abort();
  cache.clear();
  onlineManager.setOnline(priorOnline);
});
afterAll(() => {
  Reflect.set(globalThis, "WebSocket", priorSocket);
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", priorAct);
  if (ownsDom) return GlobalRegistrator.unregister();
});

test("one subscription per active workspace catches the join race, deduplicates wakes and never polls while current", async () => {
  const render = open();
  await render();
  await tick();
  expect(reads[0]?.v).toBe(1);
  expect(reads[0]?.connection).toBeString();
  expect(sockets.length).toBe(1);
  const socket = sockets[0];
  expect(socket.url).toBe(example.url);
  expect(socket.protocols).toEqual([workspaceProtocol, example.proof]);
  answer = () => Response.json({ ...payload, snapshot: undefined, revision: 3, patch: {
    from: 2, rows: [{ ...note, revision: 3, data: { text: "Second" } }],
  } });
  const challenge = socket.check();
  await tick();
  expect(reads[1]?.known).toEqual({ revision: 2, layout });
  expect(reads[1]?.challenge).toBe(challenge);
  expect(reads[1]?.connection).toBe(reads[0]?.connection);
  expect(rows[0].data.text).toBe("Second");
  expect(page.connection?.state).toBe("current");
  expect(socket.sent.map(frame => JSON.parse(frame))).toEqual([{ v: 1, type: "ack", proof: example.proof }]);
  await render(false);
  socket.check(challenge);
  await tick(600);
  expect(reads).toHaveLength(2);
  expect(socket.readyState).toBe(1);
  expect(page.connection?.duplicates).toBe(1);
  answer = () => new Response(null, { status: 403 });
  socket.check();
  await tick();
  expect(page.status).toBe("revoked");
  expect(page.current).toBeNull();
  expect(rows.length).toBe(0);
  expect(JSON.stringify(cache.getQueryCache().getAll().map(item => item.state.data))).not.toContain("Second");
  expect(socket.readyState).toBe(3);
});

test("presence survives a verified patch and requires recovery when the roster key differs", async () => {
  const presence = "e".repeat(64);
  answer = () => Response.json({ ...payload, presence });
  await open()(false);
  await tick();
  expect(present).toEqual([memberId]);
  const patch = { from: 2, rows: [{ id: note.id, revision: note.revision }], retainPresence: true };
  answer = () => Response.json({ ...payload, online: [], snapshot: undefined, patch, presence });
  sockets[0].check();
  await tick();
  expect(reads.at(-1)?.known?.presence).toBe(presence);
  expect(present).toEqual([memberId]);
  answer = live => live?.known
    ? Response.json({ ...payload, online: [], snapshot: undefined, patch, presence: "d".repeat(64) })
    : Response.json({ ...payload, online: [] });
  sockets[0].check();
  await tick();
  expect(reads).toHaveLength(4);
  expect(reads.at(-1)?.known).toBeUndefined();
  expect(present).toEqual([]);
  expect(page.status).toBe("ready");
});

test("a missing reference forces an authorized full read, activity coalesces, and withdrawal stops the socket", async () => {
  await open()();
  await tick();
  expect(sockets.length).toBe(1);
  answer = live => live?.known ? Response.json({ ...payload, snapshot: undefined, revision: 3, patch: {
    from: 2, rows: [{ id: crypto.randomUUID(), revision: 2 }],
  } }) : Response.json(payload);
  sockets[0].check();
  await tick();
  expect(reads).toHaveLength(3);
  expect(reads.at(-1)?.known).toBeUndefined();
  expect(rows[0].data.text).toBe("First");
  answer = () => Response.json(payload);
  for (let i = 0; i < 20; i++) page.setActivity?.(note, true);
  await tick(100);
  expect(reads.filter(read => read?.editing === note.id)).toHaveLength(1);
  await act(async () => lifetime.abort());
  expect(sockets[0].readyState).toBe(3);
  expect(page.current).toBeNull();
});

test("a server without V1 receives one negotiation and then the original cursor protocol", async () => {
  answer = live => live ? new Response(null, { status: 400 }) : Response.json({ ...payload, live: undefined, layout: undefined });
  await open()();
  await act(() => page.refresh());
  expect(reads[0]?.v).toBe(1);
  expect(reads.slice(1).every(read => !read)).toBe(true);
  expect(reads.length).toBeGreaterThanOrEqual(3);
  expect(sockets.length).toBe(0);
  expect(page.status).toBe("ready");
  expect(page.connection?.transport).toBe("poll");
});

test("a session expiry closes the socket and purges the query even if the server is quiet", async () => {
  const until = Date.now() + 120;
  answer = () => Response.json({ ...payload, live: { ...example, until } });
  await open()(false);
  await tick();
  sockets[0].check();
  await tick();
  expect(page.status).toBe("ready");
  await tick(140);
  expect(page.status).toBe("revoked");
  expect(sockets[0].readyState).toBe(3);
  expect(JSON.stringify(cache.getQueryCache().getAll().map(item => item.state.data))).not.toContain("First");
});

test("offline hides saved records, and reconnect reads the latest revision before resuming", async () => {
  await open()(false);
  await tick();
  sockets[0].check();
  await tick();
  await act(async () => { window.dispatchEvent(new Event("offline")); });
  expect(page.status).toBe("offline");
  expect(rows.length).toBe(0);
  expect(sockets[0].readyState).toBe(3);
  answer = () => Response.json({ ...payload, revision: 7, snapshot: {
    ...snapshot, revision: 7, rows: [{ ...note, revision: 7, data: { text: "While away" } }],
  } });
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await tick();
  expect(sockets.length).toBe(2);
  sockets[1].check();
  await tick();
  expect(rows.map(row => row.data.text)).toEqual(["While away"]);
  expect(page.connection?.state).toBe("current");
  expect(page.connection?.reconnects).toBe(1);
});

test("restoring a frozen tab checks the connection once and catches a missed notice", async () => {
  await open()(false);
  await tick();
  sockets[0].check();
  await tick();
  answer = () => Response.json({ ...payload, revision: 5, snapshot: { ...snapshot, revision: 5, rows: [] } });
  await act(async () => { window.dispatchEvent(new Event("pageshow")); });
  await tick();
  expect(sockets[0].sent.filter(message => message === "ping")).toHaveLength(1);
  expect(rows).toHaveLength(0);
  expect(reads).toHaveLength(3);
  sockets[0].dispatchEvent(new MessageEvent("message", { data: "pong" }));
  await tick();
  expect(page.connection?.state).toBe("current");
  expect(sockets).toHaveLength(1);
});

test("a transient provider failure during an active subscription retries without waiting for a new visit", async () => {
  await open()(false);
  await tick();
  sockets[0].check();
  await tick();
  let down = true;
  answer = live => Response.json({ ...payload, live: down || !live ? undefined : example });
  sockets[0].check();
  await tick();
  expect(sockets[0].readyState).toBe(3);
  expect(page.connection?.transport).toBe("poll");
  down = false;
  await tick(850);
  expect(sockets).toHaveLength(2);
  sockets[1].check();
  await tick();
  expect(page.connection?.state).toBe("current");
  expect(page.connection?.transport).toBe("socket");
  expect(page.connection?.fallbacks).toBe(1);
});

test("member links survive an idle live room but older callbacks lose access when the socket goes offline", async () => {
  await open()(false);
  await tick();
  sockets[0].check();
  await tick();
  const query = cache.getQueryCache().getAll()[0];
  cache.setQueryData(query.queryKey, query.state.data, { updatedAt: Date.now() - 60_000 });
  await tick();
  const prior = page;
  expect(prior.recordPath(note.id)).toEqual(["data", "notes", note.id]);
  expect(prior.reference(note)).toEqual({ workspaceId: id, recordId: note.id });
  expect(() => prior.reference({ ...note, revision: 1 })).toThrow("latest record");
  await act(async () => { window.dispatchEvent(new Event("offline")); });
  await tick();
  expect(prior.recordPath(note.id)).toBeNull();
  expect(() => prior.reference(note)).toThrow("access");
});

test("a replacement release retires the old pin, clears saved rows and signals the host's update state", async () => {
  await open()(false);
  await tick();
  sockets[0].check();
  await tick();
  const prior = page;
  answer = () => Response.json({ error: "workspace_update_required" }, { status: 403 });
  sockets[0].check();
  await tick();
  expect(page.connection?.state).toBe("update-required");
  expect(page.status).toBe("offline");
  expect(prior.recordPath(note.id)).toBeNull();
  expect(rows).toHaveLength(0);
  expect(sockets[0].readyState).toBe(3);
  expect(JSON.stringify(cache.getQueryCache().getAll().map(item => item.state.data))).not.toContain("First");
});

test("a page waiting for its update hides records at once and is never told that access ended", async () => {
  const render = open();
  await render(false);
  await tick();
  sockets[0].check();
  await tick();
  replaced = true;
  await render(false);
  expect(page.connection?.state).toBe("update-required");
  expect(page.status).toBe("offline");
  expect(rows).toHaveLength(0);
  await expect(page.create("Too late")).rejects.toThrow("access");
  sockets[0].check();
  await tick();
  expect(page.connection?.state).toBe("update-required");
  expect(page.status).toBe("offline");
  expect(sockets[0].readyState).toBe(3);
});

test("a delayed authorization cannot repopulate an expired projection", async () => {
  const until = Date.now() + 125;
  const response = () => Response.json({ ...payload, live: { ...example, until } });
  answer = response;
  await open()(false);
  await tick();
  const held = Promise.withResolvers<Response>();
  answer = () => held.promise;
  sockets[0].check();
  await tick(155);
  expect(page.status).toBe("revoked");
  expect(sockets[0].readyState).toBe(3);
  held.resolve(response());
  await tick();
  expect(page.status).toBe("revoked");
  expect(JSON.stringify(cache.getQueryCache().getAll().map(item => item.state.data))).not.toContain("First");
});

test("clearing a draft while disconnected cannot advertise an old editing target on reconnect", async () => {
  await open()(false);
  await tick();
  sockets[0].check();
  await tick();
  page.setActivity?.(note, true);
  await tick(80);
  expect(reads.at(-1)?.editing).toBe(note.id);
  await act(async () => { window.dispatchEvent(new Event("offline")); });
  page.setActivity?.(null);
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await tick();
  expect(reads.at(-1)?.editing).toBeUndefined();
  expect(reads.at(-1)?.typing).toBeUndefined();
});

test("a question that runs out of time is checked once when its deadline passes", async () => {
  const pending = { id: crypto.randomUUID(), by: memberId, model: "gwm_fixture", message: "Which cover?",
    expiresAt: new Date(Date.now() + 140).toISOString() };
  answer = () => Response.json({ ...payload, snapshot: { ...snapshot, pending } });
  await open()(false);
  await tick();
  sockets[0].check();
  await tick();
  expect(reads).toHaveLength(2);
  answer = () => Response.json(payload);
  await tick(300);
  expect(reads).toHaveLength(3);
  expect(page.connection?.state).toBe("current");
});

test("a mixed roster rechecks the legacy heartbeat once and returns to silence", async () => {
  const legacyUntil = Date.now() + 140;
  answer = () => Response.json({ ...payload, legacyUntil });
  await open()(false);
  await tick();
  sockets[0].check();
  await tick();
  expect(present).toEqual([memberId]);
  answer = () => Response.json({ ...payload, online: [] });
  await tick(300);
  expect(present).toEqual([]);
  await tick(380);
  expect(reads.length).toBe(3);
  expect(page.connection?.state).toBe("current");
});
