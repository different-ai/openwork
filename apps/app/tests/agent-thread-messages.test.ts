import { expect, test } from "bun:test";
import type { AutomationRunStatus } from "@openwork/types/automations";
import type { PersonalAgentChatTurn, PersonalAgentRequest } from "@openwork/types/den/personal-agents";

import { SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX } from "../src/app/types";
import { AGENT_CHAT_RUN_GROUP_LIMIT, agentThreadMessages, agentThreadTimeline } from "../src/react-app/domains/agents/agent-thread-messages";
import { groupToolReceipts, toolReceipt } from "../src/react-app/domains/agents/agent-tool-receipts-model";

const turn: PersonalAgentChatTurn = {
  id: "turn-1",
  clientMessageId: "client-1",
  message: "Check the notes",
  reply: null,
  error: null,
  status: "running",
  createdAt: "2026-11-26T18:00:00.000Z",
  finishedAt: null,
};

const pending = { clientMessageId: turn.clientMessageId, message: turn.message, createdAt: Date.parse(turn.createdAt) };

test("confirmation replaces the optimistic user message without changing its identity", () => {
  const optimistic = agentThreadMessages([], pending);
  const confirmed = agentThreadMessages([turn], pending);
  expect(confirmed).toEqual(optimistic);
  expect(confirmed).toHaveLength(1);
});

test("rich replies preserve part order, tool duration and running state", () => {
  const [user, reply] = agentThreadMessages([{
    ...turn,
    parts: [
      { type: "reasoning", text: "Reading the notes", durationMs: 1_500 },
      { type: "tool", id: "part-1", name: "read", status: "running", input: null, output: null, error: null, truncated: false, startedAt: 100 },
      { type: "text", text: "The notes contain **three items**." },
    ],
  }], null);
  expect(user.role).toBe("user");
  expect(reply.id).toBe("agent-reply:turn-1");
  expect(reply.parts.map((part) => part.type)).toEqual(["reasoning", "dynamic-tool", "text"]);
  expect(reply.parts[1]).toMatchObject({ type: "dynamic-tool", state: "input-available", callProviderMetadata: { openwork: { toolStartedAt: 100 } } });
  expect(reply.parts[2]).toMatchObject({ text: "The notes contain **three items**." });
});

test("bounded runner parts cannot replace or duplicate the complete saved reply", () => {
  const reply = "Here are all three notes, in order, with their dates.";
  const [, assistant] = agentThreadMessages([{
    ...turn,
    status: "succeeded",
    reply,
    parts: [
      { type: "text", text: "Checking your notes." },
      { type: "tool", id: "part-1", name: "read", status: "completed", input: null, output: null, error: null, truncated: false },
      { type: "text", text: "Here are all three notes" },
    ],
  }], null);
  expect(assistant.parts.map((part) => part.type)).toEqual(["dynamic-tool", "text"]);
  expect(assistant.parts[1]).toMatchObject({ type: "text", text: reply });
});

test("legacy answers stay visible and turn failures do not reveal raw provider errors", () => {
  const finishedAt = "2026-11-26T18:00:04.000Z";
  const [, reply, error] = agentThreadMessages([{
    ...turn,
    finishedAt,
    status: "failed",
    reply: "Partial answer",
    error: "private provider text",
  }], null);
  expect(reply.parts[0]).toMatchObject({ type: "text", text: "Partial answer" });
  expect(reply.metadata).toEqual({ opencode: { created: Date.parse(turn.createdAt), completed: Date.parse(finishedAt) } });
  expect(error.id.startsWith(SYNTHETIC_SESSION_ERROR_MESSAGE_PREFIX)).toBe(true);
  expect(JSON.stringify(error)).not.toContain("private provider text");
});

test("routine runs sit between chat turns by time, and a new message goes last", () => {
  const at = (iso: string) => ({ ...turn, id: iso, clientMessageId: iso, status: "succeeded" as const, reply: "ok", createdAt: iso });
  const runs = [{ id: "run-early", createdAt: Date.parse("2026-11-26T09:00:00.000Z") }, { id: "run-late", createdAt: Date.parse("2026-11-26T20:00:00.000Z") }];
  const items = agentThreadTimeline([at("2026-11-26T10:00:00.000Z"), at("2026-11-26T11:00:00.000Z"), at("2026-11-26T19:00:00.000Z")], runs,
    { clientMessageId: "new", message: "Hi", createdAt: Date.parse("2026-11-26T21:00:00.000Z") });
  expect(items.map((item) => {
    if (item.kind === "run") return item.run.id;
    if (item.kind === "chat") return item.messages.filter((message) => message.role === "user").length;
    return item.kind;
  })).toEqual(["run-early", 3, "run-late", 1]);
});

function runAt(id: string, day: number, hour: number, automationId = "routine-notes", status: AutomationRunStatus = "succeeded") {
  return { id, createdAt: new Date(2026, 10, day, hour).getTime(), automationId, status };
}

test("three settled runs of one routine form one day row with a stable key", () => {
  const morning = runAt("morning", 26, 9);
  const midday = runAt("midday", 26, 12);
  const afternoon = runAt("afternoon", 26, 15);
  const [before] = agentThreadTimeline([], [morning, midday], null);
  expect(agentThreadTimeline([], [midday, afternoon, morning], null)).toEqual([
    { kind: "run", key: before.key, run: afternoon, earlier: [midday, morning] },
  ]);
  expect(agentThreadTimeline([], [morning], null)[0]?.key).toBe(before.key);
});

test("runs on either side of local midnight have separate rows", () => {
  const beforeMidnight = runAt("last-night", 26, 23);
  const afterMidnight = runAt("today", 27, 0);
  const items = agentThreadTimeline([], [afterMidnight, beforeMidnight], null);
  expect(items).toMatchObject([
    { kind: "run", run: beforeMidnight, earlier: [] },
    { kind: "run", run: afterMidnight, earlier: [] },
  ]);
});

test("different routines stay separate even on the same day", () => {
  const notes = runAt("notes", 26, 9);
  const checklist = runAt("checklist", 26, 10, "routine-checklist");
  expect(agentThreadTimeline([], [checklist, notes], null)).toMatchObject([
    { kind: "run", run: notes, earlier: [] },
    { kind: "run", run: checklist, earlier: [] },
  ]);
});

test("a live run stays at its own time instead of joining a settled stack", () => {
  const morning = runAt("morning", 26, 9);
  const live = runAt("live", 26, 12, morning.automationId, "running");
  const afternoon = runAt("afternoon", 26, 15);
  expect(agentThreadTimeline([], [morning, live, afternoon], null)).toMatchObject([
    { kind: "run", run: live, earlier: [] },
    { kind: "run", run: afternoon, earlier: [morning] },
  ]);
});

test("a chat turn between runs stays before the stack at its latest run's time", () => {
  const morning = runAt("morning", 26, 9);
  const afternoon = runAt("afternoon", 26, 15);
  const midday = { ...turn, createdAt: new Date(2026, 10, 26, 12).toISOString() };
  expect(agentThreadTimeline([midday], [morning, afternoon], null)).toMatchObject([
    { kind: "chat", messages: [{ id: `agent-user:${turn.clientMessageId}` }] },
    { kind: "run", run: afternoon, earlier: [morning] },
  ]);
});

test("the recent-run limit counts rows and retains earlier runs in those rows", () => {
  const daily = Array.from({ length: 6 }, (_, day) => runAt(`day-${day}`, day + 21, 9));
  const latest = runAt("extra", 26, 15);
  const items = agentThreadTimeline([], [...daily, latest], null, [], AGENT_CHAT_RUN_GROUP_LIMIT);
  expect(items.map((item) => item.kind === "run" && item.run.id)).toEqual(["day-1", "day-2", "day-3", "day-4", "extra"]);
  expect(items.at(-1)).toMatchObject({ kind: "run", earlier: [daily.at(-1)] });
});

test("a visible run stack separates answered tool receipts", () => {
  const morning = runAt("morning", 26, 9);
  const midday = runAt("midday", 26, 12);
  const requestAt = (id: string, hour: number): PersonalAgentRequest => ({
    id, agentId: "agent-notes", kind: "tool", status: "allowed_once",
    requestedBy: { memberId: "member-example", name: "Notes owner" }, requestedByCaller: true,
    runId: null, connectionId: "connection-notes", connectionName: "Notes",
    toolName: "read_note", toolTitle: "Read note", summary: null, change: null, decidedBy: null,
    createdAt: new Date(2026, 10, 26, hour).toISOString(), decidedAt: null, canDecide: [],
  });
  const timeline = agentThreadTimeline([], [morning, midday], null, [requestAt("before", 11), requestAt("after", 13)]);
  const groups = groupToolReceipts(timeline, (item) => item.kind === "request" ? toolReceipt({
    role: "owner", agent: { name: "Notes keeper", ownerMemberId: "member-example" }, revision: { toolPolicy: { connections: {} } },
  }, item.request) : null, (item) => item.key);
  expect(groups).toMatchObject([
    { kind: "receipts", receipts: [{ request: { id: "before" } }] },
    { kind: "item", item: { kind: "run", run: midday, earlier: [morning] } },
    { kind: "receipts", receipts: [{ request: { id: "after" } }] },
  ]);
});

test("an answered request sits where it was answered, so later messages come after it", () => {
  const at = (iso: string) => ({ ...turn, id: iso, clientMessageId: iso, status: "succeeded" as const, reply: "ok", createdAt: iso });
  const requests = [{ id: "ask", createdAt: "2026-11-26T10:00:30.000Z", decidedAt: "2026-11-26T10:30:00.000Z" }];
  const items = agentThreadTimeline([at("2026-11-26T10:00:00.000Z"), at("2026-11-26T11:00:00.000Z")], [], null, requests);
  expect(items.map((item) => item.kind)).toEqual(["chat", "request", "chat"]);
});

test("confirmed and queued agent images stay attached to their timeline entries", () => {
  const image = { id: `fl_${"a".repeat(32)}`, name: "image.png", mediaType: "image/png" as const, size: 68 };
  const timeline = agentThreadTimeline([{ ...turn, message: "", attachments: [image] }], [], { ...pending, clientMessageId: "next", attachments: [image] });
  expect(timeline).toHaveLength(2);
  expect(timeline[0]).toMatchObject({ kind: "chat", inputs: [image] });
  expect(timeline[1]).toMatchObject({ kind: "chat", inputs: [image] });
});
