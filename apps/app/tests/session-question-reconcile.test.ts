import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { UIMessage } from "ai";
import { createClient } from "../src/app/lib/opencode";
import type { OpencodeEvent, PendingQuestion } from "../src/app/types";
import { useSessionActivityStore } from "../src/react-app/domains/session/status/session-activity-store";
import {
  __applySessionSyncEventForTest,
  __createWorkspaceSessionSyncForTest,
  questionKey,
  revalidateWorkspaceSessionSync,
  transcriptKey,
} from "../src/react-app/domains/session/sync/session-sync";
import { useSessionInteractions } from "../src/react-app/domains/session/sync/use-session-interactions";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

const ownedDom = typeof window === "undefined";
if (ownedDom) GlobalRegistrator.register({ url: "https://fixture.invalid/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const originalFetch = globalThis.fetch;
const workspaceId = "ws_questions";
const sessionId = "ses_questions";
const v1 = { workspaceId, baseUrl: "https://fixture.invalid/opencode", openworkToken: "fixture" };
const v2 = { ...v1, baseUrl: "https://fixture.invalid/opencode2" };
const question = {
  id: "que_format", sessionID: sessionId, questions: [{ header: "Format", question: "Which format?", options: [] }],
};
const questionListPath = (input: typeof v1) => input === v2 ? `/opencode2/api/session/${sessionId}/form` : "/opencode/question";
const pendingIds = () => (getReactQueryClient().getQueryData<PendingQuestion[]>(questionKey(workspaceId, sessionId)) ?? []).map((item) => item.id);
const activity = () => useSessionActivityStore.getState().recordsByWorkspaceId[workspaceId]?.[sessionId];
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
let disposeSync: (() => void) | undefined;

function useFetch(respond: (path: string) => Response | Promise<Response>) {
  globalThis.fetch = Object.assign(async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    respond(new URL(new Request(input, init).url).pathname), { preconnect: originalFetch.preconnect });
}

function drive(input = v1) {
  disposeSync = __createWorkspaceSessionSyncForTest(input);
  return (event: OpencodeEvent) => __applySessionSyncEventForTest(input, event);
}

afterEach(() => {
  disposeSync?.();
  disposeSync = undefined;
  globalThis.fetch = originalFetch;
  getReactQueryClient().clear();
  useSessionActivityStore.getState().removeSession(workspaceId, sessionId);
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  if (ownedDom) await GlobalRegistrator.unregister();
});

for (const [engine, input] of [["v1", v1], ["v2", v2]] as const) {
  test(`${engine} idle reconciles a cached question whose removal event was missed`, async () => {
    let reads = 0;
    useFetch((path) => {
      if (path !== questionListPath(input)) return Response.json({}, { status: 404 });
      reads++;
      return Response.json(input === v2 ? { data: [] } : [{ ...question, sessionID: "ses_elsewhere" }]);
    });
    const send = drive(input);
    send({ type: "question.asked", properties: question });
    expect(pendingIds()).toEqual([question.id]);
    send({ type: "session.idle", properties: { sessionID: sessionId } });
    await flush();
    expect(reads).toBe(1);
    expect(pendingIds()).toEqual([]);
    expect(activity()?.waitingQuestionIds).toEqual([]);
  });
}

test("a v2 background form the engine still lists survives idle", async () => {
  let reads = 0;
  useFetch((path) => {
    if (path !== questionListPath(v2)) return Response.json({}, { status: 404 });
    reads++;
    return Response.json({ data: [{
      id: question.id, sessionID: sessionId, metadata: { kind: "question" },
      fields: [{ key: "format", type: "string", title: "Which format?", options: [{ value: "video", label: "Video" }] }],
    }] });
  });
  const send = drive(v2);
  send({ type: "question.asked", properties: question });
  send({ type: "session.execution.succeeded", properties: { sessionID: sessionId } });
  await flush();
  expect(reads).toBe(1);
  expect(pendingIds()).toEqual([question.id]);
  expect(activity()?.waitingQuestionIds).toEqual([question.id]);
  expect(activity()?.runActive).toBeFalse();
});

test("a late ask linked to a terminal transcript tool call never becomes pending", () => {
  const send = drive();
  const terminal: UIMessage = { id: "msg_finished", role: "assistant", parts: [{
    type: "dynamic-tool", toolName: "question", toolCallId: "call_finished", state: "output-error", input: {}, errorText: "Stopped",
  }] };
  getReactQueryClient().setQueryData(transcriptKey(workspaceId, sessionId), [terminal]);
  send({ type: "question.asked", properties: { ...question, tool: { messageID: terminal.id, callID: "call_finished" } } });
  expect(pendingIds()).toEqual([]);
  expect(activity()?.waitingQuestionIds).toEqual([]);
});

test("a failed list after a run error leaves the question and waiting IDs untouched", async () => {
  let reads = 0;
  useFetch((path) => {
    if (path === questionListPath(v1)) reads++;
    return Response.json({}, { status: 503 });
  });
  const send = drive();
  send({ type: "question.asked", properties: question });
  const key = questionKey(workspaceId, sessionId);
  const before = getReactQueryClient().getQueryData(key);
  send({ type: "session.error", properties: { sessionID: sessionId, error: { name: "UnknownError", data: { message: "Run ended" } } } });
  await flush();
  expect(reads).toBe(1);
  expect(getReactQueryClient().getQueryData(key)).toBe(before);
  expect(activity()?.waitingQuestionIds).toEqual([question.id]);
});

test("a terminal list does not prune an ask received while the snapshot is in flight", async () => {
  const response = Promise.withResolvers<Response>();
  useFetch((path) => path === questionListPath(v1) ? response.promise : Response.json({}, { status: 404 }));
  const send = drive();
  getReactQueryClient().setQueryData(questionKey(workspaceId, sessionId), [{ ...question, receivedAt: Date.now() - 1 }]);
  send({ type: "session.idle", properties: { sessionID: sessionId } });
  send({ type: "question.asked", properties: { ...question, id: "que_new" } });
  response.resolve(Response.json([]));
  await flush();
  expect(pendingIds()).toEqual(["que_new"]);
  expect(activity()?.waitingQuestionIds).toEqual(["que_new"]);
});

test("legacy reconnect shares one list read across sessions without another idle event", async () => {
  let reads = 0;
  useFetch((path) => {
    if (path === questionListPath(v1)) {
      reads++;
      return Response.json([]);
    }
    return Response.json({});
  });
  const secondQuestion = { ...question, id: "que_second", sessionID: "ses_second" };
  const secondKey = questionKey(workspaceId, secondQuestion.sessionID);
  const send = drive();
  try {
    send({ type: "question.asked", properties: question });
    send({ type: "question.asked", properties: secondQuestion });
    expect(pendingIds()).toEqual([question.id]);
    expect(getReactQueryClient().getQueryData<PendingQuestion[]>(secondKey)?.map(item => item.id)).toEqual([secondQuestion.id]);
    await revalidateWorkspaceSessionSync(v1);
    await flush();
    expect(reads).toBe(1);
    expect(pendingIds()).toEqual([]);
    expect(getReactQueryClient().getQueryData(secondKey)).toEqual([]);
  } finally {
    useSessionActivityStore.getState().removeSession(workspaceId, secondQuestion.sessionID);
  }
});

test("recovery polling checks an idle session with a cached card but no waiting IDs", async () => {
  let questionReads = 0;
  useFetch((path) => {
    if (path === questionListPath(v1)) {
      questionReads++;
      return Response.json([]);
    }
    if (path.endsWith("/status")) return Response.json({});
    if (path === "/opencode/permission") return Response.json([]);
    if (path.endsWith("/todo")) return Response.json([]);
    return Response.json({ data: [] });
  });
  let tick: (() => void) | undefined;
  const interval = spyOn(window, "setInterval").mockImplementation((callback, delay) => {
    if (delay === 5_000 && typeof callback === "function") tick = callback as () => void;
    return 1;
  });
  const client = createClient(v1.baseUrl, "/fixture");
  const host = document.createElement("div");
  const root = createRoot(host);
  function Harness() {
    const { activeQuestion } = useSessionInteractions({ client, workspaceId, sessionId, workspaceRoot: "/fixture" });
    return createElement("div", null, activeQuestion?.id);
  }
  try {
    await act(async () => { root.render(createElement(Harness)); });
    await act(flush);
    expect(questionReads).toBe(1);
    await act(async () => {
      getReactQueryClient().setQueryData(questionKey(workspaceId, sessionId), [{ ...question, receivedAt: Date.now() - 1 }]);
    });
    expect(activity()?.runActive).toBeFalse();
    expect(activity()?.waitingQuestionIds).toEqual([]);
    expect(host.textContent).toBe(question.id);
    expect(tick).toBeDefined();
    await act(async () => { tick?.(); await flush(); });
    expect(questionReads).toBe(2);
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    interval.mockRestore();
  }
});
