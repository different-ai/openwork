import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
  workspaceRequest, type Fields, type WorkspaceHooks, type WorkspaceOperation,
  type WorkspaceResult, type WorkspaceSnapshot,
} from "@openwork/types/extension-workspace";
import { workspaceHooks } from "../src/react-app/kernel/modules/workspace-hooks";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { createRoot } = await import("react-dom/client");
const { WorkspaceSharing } = await import("../src/react-app/kernel/modules/workspace-sharing");
const { GuestReview } = await import("../src/react-app/kernel/modules/workspace-guest-review");
const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const memberId = "om_01j00000000000000000000000";
const id = crypto.randomUUID();
const row = { id: crypto.randomUUID(), revision: 3, by: memberId, data: { text: "Keep me" }, collection: "notes", origin: "member" } as const;
function snapshot(): WorkspaceSnapshot {
  return {
    id, name: "Review", revision: 3, role: "editor", members: [{ memberId, name: "Editor", role: "editor" }],
    rows: [row, { ...row, id: crypto.randomUUID(), data: { incompatible: true } }],
    turns: [], pending: null, guests: [], externalSharing: false,
  };
}
const decode = (fields: Fields): fields is { text: string } => typeof fields.text === "string";
function usePage(api: WorkspaceHooks) {
  const space = api.useWorkspace(id);
  const records = api.useCollection(space, "notes", decode);
  const online = api.usePresence(space);
  const conversation = api.useAgent(space);
  return { space, records, online, conversation };
}

type Page = ReturnType<typeof usePage>;
let root: Root;
let cache: QueryClient;
let latest: Page | undefined;
let current = true;
let calls: WorkspaceOperation[];
let answer: (op: WorkspaceOperation, signal: AbortSignal) => Promise<Response>;
const cursor = "b".repeat(64);
const response = (body: WorkspaceResult) => Response.json(body);
const sync = (data = snapshot()) => response({ kind: "sync", snapshot: data, revision: data.revision, cursor, online: [memberId] });
const setup = () => workspaceHooks({
  memberId, permissions: ["workspace.read", "workspace.write", "workspace.share", "workspace.presence", "workspace.agent",
    "workspace.guests", "workspace.app"], current: () => current,
  async send(body, signal) {
    const input = workspaceRequest.parse(JSON.parse(body));
    expect(input.memberId).toBe(memberId);
    calls.push(input.operation);
    return answer(input.operation, signal);
  },
});

function Probe({ api }: { api: WorkspaceHooks }) {
  latest = usePage(api);
  return null;
}

async function show(api = setup()) {
  await act(async () => root.render(<QueryClientProvider client={cache}><Probe api={api} /></QueryClientProvider>));
}
function page() {
  if (!latest) throw new Error("Hook not mounted");
  return latest;
}
async function settled(status: Page["space"]["status"]) {
  for (let i = 0; i < 80 && page().space.status !== status; i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  expect(page().space.status).toBe(status);
  return page();
}
beforeEach(() => {
  current = true;
  calls = [];
  latest = undefined;
  cache = new QueryClient();
  root = createRoot(document.createElement("div"));
  answer = async () => sync();
});
afterEach(async () => {
  await act(async () => root.unmount());
  cache.clear();
});
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  if (ownsDom) await GlobalRegistrator.unregister();
});

test("the installed client scopes its data, skips incompatible rows and sends the original revision", async () => {
  await show();
  const { records, space, online } = await settled("ready");
  expect(records.rows.map(entry => entry.data.text)).toEqual(["Keep me"]);
  expect(records.rejected).toBe(1);
  expect(online).toEqual(space.members);
  expect(space.canEdit && space.canAsk && !space.canShare && !space.canInvite).toBe(true);
  expect(() => setup().usePresence(space)).toThrow("access");
  answer = async op => op.op === "put" ? Response.json({ error: "workspace_changed" }, { status: 409 }) : sync();
  await act(async () => {
    await expect(records.update(records.rows[0], { text: "Local draft" })).rejects.toThrow("latest version");
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  expect(calls.filter(op => op.op === "put")).toEqual([{
    op: "put", workspaceId: id, collection: "notes", data: { text: "Local draft" }, expected: 3, id: row.id,
  }]);
  expect(page().records.rows[0].data.text).toBe("Keep me");
});

test("changing recipient clears the proposed grant and an item editor cannot delete the record", async () => {
  const teammate = { memberId: "om_01j00000000000000000000001", name: "Reviewer", email: "reviewer@example.test", assigned: true };
  const team = { teamId: "tem_01j00000000000000000000000", name: "Editorial" };
  const admin = { ...snapshot(), role: "admin" as const, rows: [{ ...row, parent: ["projects", "north"] }] };
  answer = async op => op.op === "people" ? response({ kind: "people", people: [teammate] })
    : op.op === "teamOptions" ? response({ kind: "teamOptions", teams: [team] })
    : op.op === "team" ? response({ kind: "saved", id, revision: 4 }) : sync(admin);
  await show();
  const { space } = await settled("ready");
  const el = document.createElement("div");
  const panel = createRoot(el);
  const button = (label: string) => Array.from(el.querySelectorAll("button")).find(btn => btn.textContent === label)!;
  const choose = async (label: string, value: string) => {
    const field = el.querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]')!;
    await act(async () => {
      field.value = value;
      field.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  const original = window.confirm;
  try {
    await act(async () => panel.render(<WorkspaceSharing space={space} noun="project" selected={row.id}
      items={[{ id: row.id, label: "Decision" }]} />));
    await act(async () => { button("Manage access").click(); });
    await choose("Person or team", teammate.memberId);
    expect(button("Share only this item").disabled).toBe(true);
    await choose("New access", "editor");
    expect(button("Share only this item").disabled).toBe(false);
    await choose("Person or team", team.teamId);
    expect(button("Share only this item").disabled).toBe(true);
    await choose("New access", "editor");
    window.confirm = () => false;
    await act(async () => { button("Share only this item").click(); });
    expect(calls.some(op => op.op === "team")).toBe(false);
    window.confirm = () => true;
    await act(async () => { button("Share only this item").click(); });
    expect(calls.filter(op => op.op === "team")).toEqual([{
      op: "team", workspaceId: id, revision: 3, teamId: team.teamId,
      resources: [{ path: ["data", "projects", "north", "notes", row.id], access: ["read", "update"] }],
    }]);
    expect(button("Share only this item").disabled).toBe(true);
  } finally {
    window.confirm = original;
    await act(async () => panel.unmount());
  }
});

test("a guest review waits for the owner and clears visible fields when the recipient changes", async () => {
  const email = "outside@example.test";
  const states: boolean[] = [];
  let saved = false;
  const data: WorkspaceSnapshot = { ...snapshot(), role: "admin", externalSharing: true };
  const page = {
    name: "Project", rows: [{ id: row.id, path: ["data", "notes", row.id], collection: "notes",
      data: { text: "Chosen item", optional: null, sent: false }, revision: 3, canUpdate: true, canDelete: false }],
    creatable: [],
  };
  answer = async op => op.op === "previewGuest" ? response({ kind: "guestPreview", preview: {
    mode: "app", sponsor: { name: "Host", memberId }, email, ended: 0, page,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(), revision: 3,
  } }) : op.op === "inviteApp" ? response({ kind: "saved", id, revision: 4 })
    : sync(data);
  await show();
  const { space } = await settled("ready");
  const el = document.createElement("div");
  const panel = createRoot(el);
  const draw = (recipient: string) => act(async () => panel.render(<GuestReview space={space} email={recipient}
    access={{ resources: [{ path: ["data", "notes"], access: ["read", "update"] }] }}
    onPendingChange={busy => states.push(busy)} onSaved={() => { saved = true; }} />));
  const click = async (label: string) => act(async () => {
    Array.from(el.querySelectorAll("button")).find(item => item.textContent === label)!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  try {
    await draw(email);
    await click("Preview guest access");
    expect(states).toEqual([true, false]);
    expect(el.textContent).toContain("Chosen item");
    expect(el.textContent).toContain("notes · View and edit");
    expect(Array.from(el.querySelectorAll("dd"), field => field.textContent)).toEqual(["Chosen item", "null", "false"]);
    await draw("different@example.test");
    expect(el.textContent).not.toContain("Chosen item");
    expect(el.textContent).not.toContain("Create guest link");
    expect(saved).toBe(false);
    await draw(email);
    await click("Preview guest access");
    await click("Create guest link");
    expect(saved).toBe(true);
    expect(states).toEqual([true, false, true, false, true, false]);
    expect(calls.filter(operation => operation.op === "inviteApp")).toHaveLength(1);
  } finally {
    await act(async () => panel.unmount());
  }
});

test("a guest review stays read-only until confirmation and pins the exact email, rules and revision", async () => {
  const email = "review@example.test";
  const path = ["data", "notes", row.id];
  const replace = crypto.randomUUID();
  const preview = {
    mode: "app", sponsor: { name: "Host", memberId }, email, replace, ended: 0,
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(), revision: 3, page: {
      name: "Review", rows: [{ id: row.id, path, data: row.data, revision: 3, collection: row.collection,
        canUpdate: false, canDelete: false }], creatable: [],
    },
  } as const;
  const data: WorkspaceSnapshot = { ...snapshot(), role: "admin", externalSharing: true };
  answer = async op => op.op === "previewGuest" ? Response.json({ kind: "guestPreview", preview })
    : op.op === "inviteApp" ? response({ kind: "saved", id, revision: 4 }) : sync(data);
  await show();
  const { space } = await settled("ready");
  const selection = [...path];
  const access = { resources: [{ path: selection, access: "viewer" }], expiresIn: "1d" } as const;
  await expect(space.previewGuest("other@example.test", access)).rejects.toThrow("latest guest preview");
  await expect(space.previewGuest(email, "notes")).rejects.toThrow("latest guest preview");
  const review = await space.previewGuest(email, access);
  selection.splice(1);
  expect(review.page.rows[0].data).toEqual(row.data);
  expect(calls.filter(input => input.op === "inviteApp")).toHaveLength(0);
  await act(async () => review.confirm());
  expect(calls.filter(input => input.op === "inviteApp")).toEqual([{
    op: "inviteApp", workspaceId: id, revision: 3, replace, email, resources: [{ path, access: "viewer" }], expiresIn: "1d",
  }]);
  answer = async () => sync({ ...snapshot(), role: "admin", externalSharing: true, revision: 4 });
  await act(async () => {
    await space.refresh();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await expect(review.confirm()).rejects.toThrow("latest guest preview");
  current = false;
  await expect(review.confirm()).rejects.toThrow("access");
  expect(calls.filter(input => input.op === "inviteApp")).toHaveLength(1);
});

test("an access check is scoped to the current member, workspace revision and selected record", async () => {
  const report = {
    source: "teams", role: "limited", teams: ["Review"], total: 1, read: 1, update: 0, remove: 0,
    ask: false, assistant: 0, assistantPeople: false,
  } as const;
  answer = async op => op.op === "explain" ? response({ kind: "access", report: { ...report, teams: [...report.teams] } })
    : op.op === "teamOptions" ? response({ kind: "teamOptions", teams: [] })
    : sync({ ...snapshot(), role: "admin" });
  await show();
  const { space } = await settled("ready");
  expect(await space.teamOptions()).toEqual([]);
  expect(await space.explain(memberId, row.id)).toEqual(report);
  expect(calls.at(-1)).toEqual({ op: "explain", workspaceId: id, target: memberId, recordId: row.id, revision: 3 });
  const count = calls.length;
  current = false;
  await expect(space.explain(memberId)).rejects.toThrow("access");
  await expect(space.teamOptions()).rejects.toThrow("access");
  expect(calls).toHaveLength(count);
});

test("a link resolves a nested record from the current snapshot without encoding its path or version", async () => {
  const nested = { ...row, parent: ["teams", "north"], collection: "decisions" };
  answer = async () => sync({ ...snapshot(), rows: [nested] });
  await show();
  const { space } = await settled("ready");
  expect(space.reference()).toEqual({ workspaceId: id });
  expect(space.reference(nested)).toEqual({ workspaceId: id, recordId: row.id });
  expect(space.recordPath(row.id)).toEqual(["data", "teams", "north", "decisions", row.id]);
  expect(space.recordPath(crypto.randomUUID())).toBeNull();
  expect(() => space.reference({ id: row.id, revision: 2 })).toThrow();
  answer = async () => sync({ ...snapshot(), revision: 4, rows: [] });
  await act(async () => {
    await space.refresh();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  expect(space.recordPath(row.id)).toBeNull();
  expect(() => space.reference(nested)).toThrow();
  current = false;
  expect(space.recordPath(row.id)).toBeNull();
  expect(() => space.reference(nested)).toThrow();
});

test("preparing a question measures saved inputs locally and sends only their references", async () => {
  await show();
  const { conversation, records } = await settled("ready");
  const note = records.rows[0];
  const message = "What changed? 📝";
  const question = conversation.prepare(message, { records: [note] });
  expect(question).not.toBeNull();
  if (!question) throw new Error("Question unavailable");
  const input = JSON.stringify({ workspace: "Review", members: [], records: [row], history: [], requester: memberId, request: message });
  expect(question.bytes).toBe(new TextEncoder().encode(input).byteLength);
  expect(question.limit).toBe(96 * 1024);
  expect(conversation.prepare(message, { records: [] })).toBeNull();
  expect(conversation.prepare(message, { records: [note, note] })).toBeNull();
  expect(conversation.prepare(message, { records: [{ ...note, revision: 2 }] })).toBeNull();
  expect(calls.filter(op => op.op !== "sync")).toEqual([]);
  answer = async op => op.op === "send" ? response({ kind: "saved", id, revision: 5 }) : sync();
  await act(async () => {
    await question.send({ model: "gwm_test" });
    await new Promise(resolve => setTimeout(resolve, 10));
  });
  expect(calls.filter(op => op.op === "send")).toEqual([{
    op: "send", workspaceId: id, revision: 3, message, model: "gwm_test", records: [{ id: row.id, revision: row.revision }],
  }]);
  current = false;
  await expect(question.send({ model: "gwm_test" })).rejects.toThrow("access");
  expect(calls.filter(op => op.op === "send")).toHaveLength(1);
});

test("a temporary outage hides the snapshot, recovers without replaying writes and ends on revocation", async () => {
  await show();
  const before = await settled("ready");
  answer = async () => new Response(null, { status: 502 });
  await act(async () => {
    await expect(before.records.create({ text: "Unconfirmed" })).rejects.toThrow("confirm");
  });
  const offline = await settled("offline");
  expect(offline.records.rows).toHaveLength(0);
  expect(offline.space.current).toBeNull();
  expect(before.space.recordPath(row.id)).toBeNull();
  expect(() => before.space.reference()).toThrow();
  await expect(before.records.create({ text: "Stale callback" })).rejects.toThrow("access");
  answer = async () => sync();
  await act(async () => offline.space.refresh());
  const recovered = await settled("ready");
  expect(recovered.records.rows.length).toBe(1);
  expect(calls.filter(op => op.op === "put")).toHaveLength(1);
  answer = async () => new Response(null, { status: 403 });
  await act(async () => recovered.space.refresh());
  const revoked = await settled("revoked");
  expect(revoked.records.rows.length).toBe(0);
  expect(revoked.online.length).toBe(0);
  const count = calls.length;
  await expect(before.conversation.models()).rejects.toThrow("access");
  expect(calls).toHaveLength(count);
});

test("a new activation cannot reuse the previous snapshot and disconnect aborts the outstanding read", async () => {
  await show();
  await settled("ready");
  const started = Promise.withResolvers<AbortSignal>();
  answer = async (_, signal) => {
    started.resolve(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };
  await show();
  const signal = await started.promise;
  expect(page().space.status).toBe("loading");
  expect(page().records.rows).toHaveLength(0);
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
});

test("a late signed-in response never populates a different account", async () => {
  answer = async () => {
    current = false;
    return sync();
  };
  await show();
  const state = await settled("revoked");
  expect(state.space.current).toBeNull();
  expect(state.records.rows).toHaveLength(0);
});
