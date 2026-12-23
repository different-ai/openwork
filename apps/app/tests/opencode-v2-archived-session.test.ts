import { afterEach, expect, test } from "bun:test";
import { createClientV2 } from "../src/app/lib/opencode-v2-adapter";
import { setSessionArchived } from "../src/app/lib/opencode-session";

const base = "http://127.0.0.1:9/workspace/ws_1/opencode2";
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

// A v1 chat archived before the engine upgrade keeps its archive time in v2,
// but v2 has no unarchive. It must open as an active chat, never read-only (#6367).
test("a v2 session with a copied v1 archive time is active", async () => {
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async () => Response.json({ location: { directory: "/tmp/ws" }, data: {
      id: "ses_1", title: "Archived in v1", time: { created: 1, updated: 2, archived: 3 },
    } }),
  });
  const client = createClientV2(base, "/tmp/ws", { token: "t" });
  const result = await client.session.get({ sessionID: "ses_1" });
  expect(result.error).toBeUndefined();
  expect(result.data?.time).toEqual({ created: 1, updated: 2 });
});

test("a native engine still probes the version once and uses its ordinary session list and archive updates", async () => {
  const requests: string[] = [];
  let archived = false;
  const session = () => ({ id: "ses_1", title: "Native", time: { created: 1, updated: 2, ...(archived ? { archived: 3 } : {}) } });
  const respond: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.split("/opencode2")[1];
    const body = request.method === "PATCH" ? await request.text() : "";
    requests.push(`${request.method} ${path}${body ? ` ${body}` : ""}`);
    if (path === "/api/info") return Response.json({ data: { version: "2.4.3" } });
    if (body) archived = JSON.parse(body).archived === true;
    return Response.json({ data: path === "/api/session" ? [session()] : session() });
  };
  const url = base.replace("ws_1", "ws_2");
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: respond });
  const client = createClientV2(url, undefined, {});
  expect((await setSessionArchived(client, "ses_1", true)).time.archived).toBe(3);
  expect((await client.listSessionsPage()).data?.[0]?.time.archived).toBe(3);
  expect((await setSessionArchived(client, "ses_1", false)).time.archived).toBeUndefined();
  expect(requests).toEqual([
    'PATCH /api/session/ses_1 {"archived":true}',
    "GET /api/info",
    "GET /api/session",
    'PATCH /api/session/ses_1 {"archived":false}',
  ]);
});
