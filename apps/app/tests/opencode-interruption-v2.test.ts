import { expect, test } from "bun:test";

import { interruptSessionTurn, sessionNeedsStop } from "../src/app/lib/opencode-interruption";
import { createClientV2, type UndeliveredInput } from "../src/app/lib/opencode-v2-adapter";
import { attachmentMarker, composeV2Prompt, wrapPastedText } from "../src/app/lib/v2-prompt-context";

test.each([200, 404])("V2 Stop withdraws only the interrupted tree's requests (child permission lookup: %s)", async childPermissionStatus => {
  const directory = "/tmp/v2-interruption";
  const rootID = "ses_root";
  const childID = "ses_child";
  const ids = [rootID, childID];
  const requests: string[] = [];
  const rejected: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path === "/opencode2/api/info") return Response.json({ version: "2.4.6" });
    if (path === "/opencode2/api/session/active") return Response.json({});
    const [, sessionID, resource, requestID] = path.match(/^\/opencode2\/api\/session\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+)(?:\/reply)?)?$/) ?? [];
    if (ids.includes(sessionID)) {
      const questionID = `form_${sessionID}`;
      const permissionID = `perm_${sessionID}`;
      if (!resource) return Response.json({ id: sessionID, location: { directory }, ...(sessionID === childID ? { parentID: rootID } : {}) });
      if (resource === "message") return Response.json(sessionID === rootID ? [
        { id: "msg_user", type: "user", time: { created: 1 }, content: [] },
        { id: "msg_assistant", type: "assistant", time: { created: 2 }, content: [{
          type: "tool", id: "call_child", name: "subagent",
          state: { status: "running", input: {}, metadata: { sessionID: childID } },
        }] },
      ] : []);
      if (resource === "interrupt") return Response.json({ interrupted: true });
      if (resource === "form" && !requestID) return Response.json(rejected.includes(questionID) ? [] : [{
        id: questionID, sessionID, metadata: { kind: "question" }, fields: [{ type: "string", key: "answer" }],
      }]);
      if (resource === "form" && requestID === questionID && request.method === "DELETE") {
        rejected.push(questionID);
        return new Response(null, { status: 204 });
      }
      if (resource === "permission" && !requestID) {
        if (sessionID === childID && childPermissionStatus === 404) return new Response(null, { status: 404 });
        return Response.json([{ id: permissionID, sessionID, action: "edit", resources: ["file.txt"] }]);
      }
      if (resource === "permission" && requestID === permissionID && request.method === "POST" && path.endsWith("/reply")) {
        const body = await request.json() as { reply?: string };
        if (body.reply === "reject") rejected.push(permissionID);
        return new Response(null, { status: 204 });
      }
    }
    return new Response(null, { status: 404 });
  } });
  try {
    const baseUrl = `http://127.0.0.1:${server.port}/opencode2`;
    const client = createClientV2(baseUrl, directory, {});
    const dismissed = new Map<string, string[]>();
    await interruptSessionTurn(baseUrl, client, rootID, directory, {
      onStoppedQuestions: (id, withdrawn, remaining) => {
        expect([...remaining]).toEqual([]);
        dismissed.set(id, [...withdrawn]);
      },
    });
    expect([...dismissed].sort()).toEqual(ids.map(id => [id, [`form_${id}`]]).sort());
    expect(sessionNeedsStop(baseUrl, rootID)).toBe(false);
    expect(requests.filter(request => /^GET .*\/(form|permission)$/.test(request)).sort()).toEqual(
      ids.flatMap(id => ["form", "form", "permission"].map(resource => `GET /opencode2/api/session/${id}/${resource}`)).sort(),
    );
    expect(requests).not.toContain("GET /opencode2/api/session");
    expect(requests).not.toContain("GET /opencode2/api/form");
    expect(rejected.sort()).toEqual([
      `form_${rootID}`, `form_${childID}`, `perm_${rootID}`, ...(childPermissionStatus === 200 ? [`perm_${childID}`] : []),
    ].sort());
  } finally {
    server.stop(true);
  }
});

function serveStoppableSession(inbox: { status: number; items: unknown[]; cancelDelayMs?: number }) {
  const directory = "/tmp/v2-undelivered-input";
  const sessionID = "ses_steered";
  const requests: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    requests.push(`${request.method} ${path}`);
    if (path === "/opencode2/api/info") return Response.json({ version: "2.4.6" });
    if (path === "/opencode2/api/session/active") return Response.json({});
    if (path === `/opencode2/api/session/${sessionID}`) return Response.json({ id: sessionID, location: { directory } });
    if (path === `/opencode2/api/session/${sessionID}/message`) return Response.json([]);
    if (path === `/opencode2/api/session/${sessionID}/interrupt`) return Response.json({ interrupted: true });
    if (path === `/opencode2/api/session/${sessionID}/form` || path === `/opencode2/api/session/${sessionID}/permission`) return Response.json([]);
    if (path === `/opencode2/api/session/${sessionID}/inbox`) {
      return inbox.status === 200 ? Response.json({ data: inbox.items }) : new Response(null, { status: inbox.status });
    }
    if (path.startsWith(`/opencode2/api/session/${sessionID}/inbox/`) && request.method === "DELETE") {
      return inbox.cancelDelayMs
        ? new Promise<Response>((resolve) => setTimeout(() => resolve(new Response(null, { status: 204 })), inbox.cancelDelayMs))
        : new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  } });
  const baseUrl = `http://127.0.0.1:${server.port}/opencode2`;
  return { server, baseUrl, directory, sessionID, requests, client: createClientV2(baseUrl, directory, {}) };
}

test("Stop hands back follow-ups the engine had not yet given to the agent, in the person's own words", async () => {
  const words = `Quick question: which file is ${wrapPastedText("the big one")} ${attachmentMarker("notes.txt")}`;
  const engine = serveStoppableSession({ status: 200, items: [
    { id: "msg_steered", type: "user", delivery: "steer", payload: { text: composeV2Prompt(words, ["Attached file: notes.txt"]) } },
    { id: "cmp_pending", type: "compaction", delivery: "steer", payload: {} },
  ] });
  try {
    const order: string[] = [];
    let restored: UndeliveredInput[] = [];
    await interruptSessionTurn(engine.baseUrl, engine.client, engine.sessionID, engine.directory, {
      restoreUndeliveredInput: (input) => { restored = input; order.push("restored"); },
      onStopped: () => order.push("stopped"),
    });
    expect(restored).toEqual([{ id: "msg_steered", text: "Quick question: which file is the big one" }]);
    expect(order).toEqual(["restored", "stopped"]);
    expect(engine.requests).toContain(`DELETE /opencode2/api/session/${engine.sessionID}/inbox/msg_steered`);
    expect(engine.requests).not.toContain(`DELETE /opencode2/api/session/${engine.sessionID}/inbox/cmp_pending`);
    expect(engine.requests.indexOf(`POST /opencode2/api/session/${engine.sessionID}/interrupt`))
      .toBeLessThan(engine.requests.indexOf(`GET /opencode2/api/session/${engine.sessionID}/inbox`));
  } finally {
    engine.server.stop(true);
  }
});

test("a follow-up Stop already withdrew still comes back when Stop times out, and no more are withdrawn", async () => {
  const engine = serveStoppableSession({ status: 200, cancelDelayMs: 150, items: [
    { id: "msg_first", type: "user", delivery: "steer", payload: { text: "First question" } },
    { id: "msg_second", type: "user", delivery: "steer", payload: { text: "Second question" } },
  ] });
  try {
    let restored: UndeliveredInput[] = [];
    const handedBack = new Promise<void>((resolve) => {
      void interruptSessionTurn(engine.baseUrl, engine.client, engine.sessionID, engine.directory, {
        timeoutMs: 100,
        restoreUndeliveredInput: (input) => { restored = input; resolve(); },
      }).catch(() => {});
    });
    await handedBack;
    expect(restored).toEqual([{ id: "msg_first", text: "First question" }]);
    expect(engine.requests).not.toContain(`DELETE /opencode2/api/session/${engine.sessionID}/inbox/msg_second`);
  } finally {
    engine.server.stop(true);
  }
});

test("interruptions that do not restore input leave the engine's pending follow-ups for the next send", async () => {
  const engine = serveStoppableSession({ status: 200, items: [{ id: "msg_steered", type: "user", delivery: "steer", payload: { text: "Keep me" } }] });
  try {
    await interruptSessionTurn(engine.baseUrl, engine.client, engine.sessionID, engine.directory);
    expect(engine.requests.some((request) => request.includes("/inbox"))).toBe(false);
  } finally {
    engine.server.stop(true);
  }
});

test("Stop still completes when the engine cannot list pending follow-ups", async () => {
  const engine = serveStoppableSession({ status: 404, items: [] });
  try {
    let restored = false;
    await interruptSessionTurn(engine.baseUrl, engine.client, engine.sessionID, engine.directory, {
      restoreUndeliveredInput: () => { restored = true; },
    });
    expect(restored).toBe(false);
    expect(sessionNeedsStop(engine.baseUrl, engine.sessionID)).toBe(false);
  } finally {
    engine.server.stop(true);
  }
});
