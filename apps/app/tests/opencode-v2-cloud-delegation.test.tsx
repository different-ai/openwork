import { afterEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { cloudPermissionChildId } from "../src/react-app/domains/session/sync/cloud-delegation-permission";
import { interruptSessionTurn } from "../src/app/lib/opencode-interruption";
import { restoreUndeliveredInput } from "../src/react-app/domains/session/sync/durable-inbox";
import { getComposerDraft, useComposerStateStore } from "../src/react-app/domains/session/surface/composer-state-store";
import { createClientV2, setV2ExternalEngine } from "../src/app/lib/opencode-v2-adapter";
import { PermissionApprovalPanel } from "../src/react-app/domains/session/chat/permission-approval-modal";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import { __applySessionSyncEventForTest, __createWorkspaceSessionSyncForTest, seedSessionState, trackWorkspaceSessionSync } from "../src/react-app/domains/session/sync/session-sync";
import { ComposerSubagentTracker } from "../src/react-app/domains/session/surface/composer/composer-subagent-tracker";
import { snapshotToUIMessages } from "../src/react-app/domains/session/sync/usechat-adapter";
import { subagentNoticeFromMessage } from "../src/components/chat/background-tasks";
import { isTaskToolPart, taskChildSessionId } from "../src/lib/build-in-tools";

const cloudBase = "https://den.example.test/v1/cloud/chats/engine/opencode2";
const nativeBase = "http://127.0.0.1:9/workspace/ws_fixture/opencode2";
const parent = "ses_parent";
const child = "ses_child";
const started = 1_764_000_000_000;
const directory = "/fixture";
const session = (id: string, title: string, parentID?: string) => ({ id, title, parentID, location: { directory }, time: { created: started, updated: started } });
const input = { agent: "general", description: "Check the checklist", prompt: "Read the checklist" };
const job = { id: "job_child", kind: "subagent", sessionID: parent, childSessionID: child, status: "running",
  description: input.description, agent: input.agent, time: { started } };
const approval = { sessionID: parent, id: "perm_child", action: "read", resources: ["checklist.txt"], metadata: { openworkChildSessionID: child } };
const tool = (state: object) => ({ type: "tool", tool: "subagent", callID: "call_task", state, time: { created: started, ran: started, completed: started + 200 } });
const assistant = (content: object[], sessionID = parent) => ({ sessionID, id: "msg_assistant", type: "assistant", content, time: { created: started } });
const notice = (state: string) => ({ sessionID: parent, id: "msg_notice", type: "synthetic", description: input.description,
  metadata: { source: "subagent", childID: child, state } });
const event = (type: string, data: object) => ({ type, data, created: started, location: { directory } });
const call = { sessionID: parent, messageID: "msg_assistant", callID: "call_task" };

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  setV2ExternalEngine(null);
});

function fixture({ cloud = true, events = [], validChild = true, state = "running" }: {
  cloud?: boolean; events?: object[]; validChild?: boolean; state?: "running" | "completed" | "error" | "cancelled";
} = {}) {
  const requests: string[] = [];
  const interruptBodies: unknown[] = [];
  let parentInbox = [{ id: "msg_queued", type: "user", payload: { text: "Continue tomorrow" } }];
  let running = state === "running";
  const transport: typeof fetch = async (source, init) => {
    const request = new Request(source, init);
    const url = new URL(request.url);
    const path = url.pathname.replace(/^.*\/opencode2/, "");
    requests.push(`${request.method} ${path}${url.search}`);
    const json = (data: unknown) => Response.json({ data });
    if (path === "/api/info") return json({ version: "2.4.3" });
    if (path === "/api/event") return new Response(events.map(value => `data: ${JSON.stringify(value)}\n\n`).join(""));
    if (path === "/api/session") return json([session(child, input.description, validChild ? parent : "ses_other"), session("ses_other", "Other")]);
    if (path === "/api/session/active") return json(running ? { [parent]: { type: "running" }, [child]: { type: "running" } } : {});
    if (path === `/api/session/${parent}`) return json(session(parent, "Release"));
    if (path === `/api/session/${child}`) return json(session(child, input.description, parent));
    if (path === `/api/session/${child}/message`) return json([assistant([{ type: "text", text: "Checklist checked." }], child)]);
    if (path === `/api/session/${parent}/message`) {
      return json([assistant([tool({ status: running ? "running" : "completed", input, metadata: { sessionID: child },
        ...(running ? {} : { content: [{ type: "text", text: "Started the task." }] }),
      })]), ...(state === "running" ? [] : [notice(state)])]);
    }
    if (path === "/api/experimental/job") return json(running ? [job] : []);
    if (path === "/api/experimental/job/job_child/cancel") return cloud ? new Response(null, { status: 404 }) : new Response(null, { status: 204 });
    if (path === `/api/session/${parent}/permission`) return json([approval]);
    if (path === `/api/session/${parent}/permission/${approval.id}/reply`) return new Response(null, { status: 204 });
    if (path === `/api/session/${parent}/inbox`) return json(parentInbox);
    if (path === `/api/session/${child}/interrupt` || path === `/api/session/${parent}/interrupt`) {
      const body = await request.json();
      interruptBodies.push(body);
      running = false;
      if (path === `/api/session/${parent}/interrupt` && Array.isArray(body.withdrawInboxIds)) {
        const withdrawnInboxIds = parentInbox.map(({ id }) => id).filter(id => body.withdrawInboxIds.includes(id));
        parentInbox = parentInbox.filter(({ id }) => !withdrawnInboxIds.includes(id));
        return Response.json({ interrupted: true, withdrawnInboxIds });
      }
      return json({ interrupted: true });
    }
    return new Response(null, { status: 404 });
  };
  if (cloud) setV2ExternalEngine({ matches: base => base === cloudBase, fetchFor: () => transport, operationsFor: () => ({ durableInbox: true }) });
  else globalThis.fetch = transport;
  const connect = () => createClientV2(cloud ? cloudBase : nativeBase, directory, {});
  return { client: connect(), connect, requests, interruptBodies, parentInbox: () => [...parentInbox] };
}

async function translated(client: ReturnType<typeof createClientV2>) {
  const { stream } = await client.event.subscribe();
  return Array.fromAsync(stream);
}

test("a new Cloud client reconstructs the running child and opens its history", async () => {
  const engine = fixture();
  const client = engine.connect();
  expect((await client.session.children({ sessionID: parent })).data).toMatchObject([{ id: child, parentID: parent, title: input.description }]);
  expect((await client.session.status()).data).toEqual({ [parent]: { type: "busy" }, [child]: { type: "busy" } });
  expect((await client.listRunningJobs(parent)).data).toMatchObject([{ kind: "subagent", childSessionId: child }]);
  expect((await client.session.get({ sessionID: child })).data).toMatchObject({ parentID: parent });
  expect((await client.session.messages({ sessionID: child, limit: 24 })).data?.[0]).toMatchObject({ parts: [{ type: "text", text: "Checklist checked." }] });
  expect((await client.session.messages({ sessionID: parent })).data?.[0]?.parts[0]).toMatchObject({ tool: "task", state: { status: "running", metadata: { sessionId: child } } });
});

test("tracking a reopened parent hydrates a verified child into workspace activity", async () => {
  fixture();
  const discovered = Promise.withResolvers<string>();
  const scope = { workspaceId: "cloud:fixture", baseUrl: cloudBase, openworkToken: "fixture", visibleSessionId: parent,
    onSessionCreated: ({ id }: { id: string }) => discovered.resolve(id) };
  const dispose = __createWorkspaceSessionSyncForTest(scope);
  const untrack = trackWorkspaceSessionSync(scope, parent);
  try {
    expect(await discovered.promise).toBe(child);
    const records = useSessionActivityStore.getState().recordsByWorkspaceId[scope.workspaceId];
    expect(records?.[parent]?.childSessionIds).toEqual([child]);
    expect(records?.[child]?.runActive).toBe(true);
  } finally {
    untrack();
    dispose();
  }
});

test("Cloud streams the ordinary child creation, job, tool progress, result, and execution events", async () => {
  const { client } = fixture({ events: [
    event("session.tool.input.started", { ...call, name: "subagent" }),
    event("session.tool.called", { ...call, input }),
    event("session.created", session(child, input.description, parent)),
    event("session.execution.started", { sessionID: child }),
    event("experimental.job.updated", { info: job }),
    event("session.tool.progress", { ...call, metadata: { sessionID: child } }),
    event("session.tool.success", { ...call, content: [{ type: "text", text: "Checked." }] }),
    event("session.execution.succeeded", { sessionID: child }),
  ] });
  const events = await translated(client);
  expect(events).toContainEqual(expect.objectContaining({ type: "session.created", properties: expect.objectContaining({ info: expect.objectContaining({ id: child, parentID: parent }) }) }));
  expect(events).toContainEqual({ type: "experimental.job.updated", properties: { sessionID: parent, info: job } });
  expect(events.filter(e => e.type === "message.part.updated").slice(-2)).toMatchObject([
    { properties: { part: { tool: "task", state: { status: "running", metadata: { sessionId: child } } } } },
    { properties: { part: { tool: "task", state: { status: "completed", output: "Checked.", metadata: { sessionId: child } } } } },
  ]);
  expect(events.at(-1)).toMatchObject({ type: "session.execution.succeeded", properties: { sessionID: child } });
});

test("Cloud live cancellation produces an interrupted child and an ordinary stopped notice", async () => {
  const { client } = fixture({ events: [
    event("session.execution.interrupted", { sessionID: child, reason: "user" }),
    event("session.inbox.enqueued", { sessionID: parent, inboxID: "msg_notice", item: { type: "synthetic", payload: notice("cancelled") } }),
  ] });
  const events = await translated(client);
  expect(events).toContainEqual(expect.objectContaining({ type: "session.execution.interrupted" }));
  expect(events).toContainEqual(expect.objectContaining({ type: "message.part.updated", properties: expect.objectContaining({
    part: expect.objectContaining({ text: "Sub-agent stopped" }),
  }) }));
  expect(events.some(event => event.type === "session.error")).toBe(false);
  const scope = { workspaceId: "cloud:fixture-live", baseUrl: cloudBase, openworkToken: "fixture" };
  const dispose = __createWorkspaceSessionSyncForTest(scope);
  const untrack = trackWorkspaceSessionSync(scope, parent);
  try {
    for (const item of events) __applySessionSyncEventForTest(scope, item);
    expect(useSessionActivityStore.getState().recordsByWorkspaceId[scope.workspaceId]?.[child]?.delegationOutcome).toBe("stopped");
  } finally {
    untrack();
    dispose();
  }
});

test.each([["completed", "finished"], ["error", "failed"], ["cancelled", "stopped"]] satisfies ["completed" | "error" | "cancelled", string][])(
  "Cloud history renders the existing %s outcome after reconnect", async (state, outcome) => {
    const { client } = fixture({ state });
    const messages = (await client.session.messages({ sessionID: parent })).data ?? [];
    const ui = snapshotToUIMessages({ messages });
    expect(ui.map(subagentNoticeFromMessage).filter(Boolean)).toMatchObject([{ childSessionId: child, outcome }]);
    const part = ui.flatMap(message => message.parts).find(isTaskToolPart);
    expect(part && taskChildSessionId(part)).toBe(child);
    expect(part?.state).toBe("output-available");
    const snapshotSession = (await client.session.get({ sessionID: parent })).data;
    if (!snapshotSession) throw new Error("Missing session fixture");
    const scope = { workspaceId: `cloud:fixture-${outcome}`, baseUrl: cloudBase, openworkToken: "fixture" };
    const dispose = __createWorkspaceSessionSyncForTest(scope);
    try {
      seedSessionState(scope.workspaceId, { session: snapshotSession, messages }, { engine: "v2" });
      expect(useSessionActivityStore.getState().recordsByWorkspaceId[scope.workspaceId]?.[child]?.delegationOutcome).toBe(outcome);
    } finally {
      dispose();
    }
  },
);

test("a job stop verifies the current Cloud child and leaves the parent queue untouched", async () => {
  const { client, requests, interruptBodies, parentInbox } = fixture();
  expect((await client.cancelRunningJob(parent, job.id)).error).toBeUndefined();
  expect(requests).toEqual([
    "GET /api/experimental/job?status=running&sessionID=ses_parent",
    "GET /api/session?parentID=ses_parent&limit=100",
    "POST /api/session/ses_child/interrupt",
  ]);
  expect(interruptBodies).toEqual([{}]);
  expect(parentInbox().map(({ id }) => id)).toEqual(["msg_queued"]);
  expect((await client.listRunningJobs(parent)).data).toEqual([]);
});

test("Cloud job stop does not interrupt a job whose child is no longer owned by the parent", async () => {
  const { client, requests } = fixture({ validChild: false });
  await expect(client.cancelRunningJob(parent, job.id)).rejects.toThrow("no longer part");
  expect(requests.some(request => request.startsWith("POST"))).toBe(false);
});

test("Cloud whole-turn stop delegates the tree to one root interrupt and does not touch the inbox", async () => {
  const { client, requests } = fixture();
  let stopped = 0;
  await interruptSessionTurn(cloudBase, client, parent, directory, {
    onStopped: () => { stopped += 1; }, restoreUndeliveredInput: () => { throw new Error("Unexpected queue change"); },
  });
  expect(stopped).toBe(1);
  expect(requests.filter(request => request.startsWith("POST") || request.includes("/inbox"))).toEqual(["POST /api/session/ses_parent/interrupt"]);
});

test("stopping the delegating parent restores its confirmed queue to the composer with no child request", async () => {
  const { client, requests, interruptBodies, parentInbox } = fixture();
  const composer = useComposerStateStore.getState();
  composer.setDraft(parent, "Already drafting");
  try {
    await interruptSessionTurn(cloudBase, client, parent, directory, {
      durableInbox: { restore: items => restoreUndeliveredInput(parent, "fixture-owner", items) },
    });
    expect(interruptBodies).toEqual([{ withdrawInboxIds: ["msg_queued"] }]);
    expect(requests.filter(request => request.startsWith("POST") || request.includes("/inbox"))).toEqual([
      "GET /api/session/ses_parent/inbox", "POST /api/session/ses_parent/interrupt",
    ]);
    expect(parentInbox()).toEqual([]);
    expect(getComposerDraft(useComposerStateStore.getState(), parent)).toBe("Already drafting\n\nContinue tomorrow");
  } finally {
    composer.clearSession(parent);
  }
});

test("child approval is attributed from its real id but read and answered in the root", async () => {
  const { client, requests } = fixture({ events: [event("permission.asked", approval)] });
  const permission = (await client.v2.session.permission.list({ sessionID: parent })).data?.data[0];
  expect(cloudPermissionChildId(permission?.metadata)).toBe(child);
  expect(permission?.sessionID).toBe(parent);
  if (!permission) throw new Error("Missing approval fixture");
  const sourceId = cloudPermissionChildId(permission.metadata);
  const sourceTitle = sourceId ? (await client.session.get({ sessionID: sourceId })).data?.title : undefined;
  const html = renderToStaticMarkup(<PermissionApprovalPanel sourceTitle={sourceTitle} permissionScope="once" respondPermission={() => {}}
    permission={{ ...permission, permission: permission.action, patterns: permission.resources, metadata: permission.metadata ?? {},
      protocol: "v2", receivedAt: started, always: [] }} />);
  expect(html).toContain(`Requested by ${input.description}`);
  expect((await translated(client)).at(-1)).toMatchObject({ type: "permission.asked", properties: approval });
  const reply = await client.v2.session.permission.reply({ sessionID: parent, requestID: approval.id, reply: "once" });
  expect(reply.response.status).toBe(204);
  expect(requests.filter(request => request.startsWith("POST"))).toEqual(["POST /api/session/ses_parent/permission/perm_child/reply"]);
});

test("non-Cloud V2 keeps the native job list and cancellation requests", async () => {
  const { client, requests } = fixture({ cloud: false });
  expect((await client.cancelRunningJob(parent, job.id)).error).toBeUndefined();
  expect(requests).toEqual([
    "GET /api/experimental/job?status=running&sessionID=ses_parent&location%5Bdirectory%5D=%2Ffixture",
    "POST /api/experimental/job/job_child/cancel?location%5Bdirectory%5D=%2Ffixture",
  ]);
});

test("the ordinary tracker renders the same child row from either engine", async () => {
  const render = async (client: ReturnType<typeof createClientV2>) => {
    const messages = snapshotToUIMessages({ messages: (await client.session.messages({ sessionID: parent })).data ?? [] });
    const jobs = (await client.listRunningJobs(parent)).data ?? [];
    return renderToStaticMarkup(<ComposerSubagentTracker workspaceId="fixture" parentActive syncDegraded={false}
      messages={messages} jobs={jobs} onOpenSubagentSession={() => {}} onStopSubagentSession={() => {}} />);
  };
  const cloud = await render(fixture().client);
  const native = await render(fixture({ cloud: false }).client);
  expect(cloud).toContain(`data-subagent-session-id="${child}"`);
  expect(cloud).toContain(input.description);
  expect(cloud).toBe(native);
});
