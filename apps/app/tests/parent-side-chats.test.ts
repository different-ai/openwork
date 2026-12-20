import { afterAll, afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { SidebarSessionItem, WorkspaceSessionGroup } from "../src/app/types";

const ownsDom = typeof window === "undefined";
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

const { buildParentSideChats, parentSideChatKeys, returnToParentEligibility, returnToParentMenuProps, enqueueSideChatOwnershipWrite, rollUpParentSideChatAttention, hideParentSideChat } = await import("../src/react-app/domains/session/sidebar/parent-side-chats");
const { buildSessionFeed } = await import("../src/react-app/domains/session/sidebar/session-feed");
const { withSideChatActivity } = await import("../src/react-app/domains/session/sidebar/side-chat-status");
const { createWorkspaceSessionAttentionSelector, sessionAttentionSidebarStatus } = await import("../src/react-app/domains/session/status/session-attention");
const { useSessionManagementStore } = await import("../src/react-app/domains/session/sidebar/session-management-store");
const { closeSideChatPane, hasSideChatDraftContent, sidePaneOpenOptions } = await import("../src/react-app/domains/session/chat/close-side-chat-pane");
const { newSessionDraftOwnerKey, openNewSessionDraft } = await import("../src/react-app/domains/session/chat/new-session-destination");
const { beginPendingConversation, usePendingConversationStore } = await import("../src/react-app/domains/session/chat/pending-conversation-store");
const { useWorkbenchStore, workbenchSessionKey, workbenchSideChatsOf } = await import("../src/react-app/domains/session/chat/workbench-store");
const { useComposerStateStore } = await import("../src/react-app/domains/session/surface/composer-state-store");
const { getSessionDraft, saveSessionDraft } = await import("../src/react-app/domains/session/sync/draft-store");
const { createOpenworkServerClient } = await import("../src/app/lib/openwork-server");
const { createRouteSessionOnEngine } = await import("../src/react-app/shell/route-workspaces");

const session = (id: string, parentID?: string, extensions?: Partial<SidebarSessionItem>): SidebarSessionItem => ({
  id, title: id, time: { created: 1 }, ...(parentID ? { openworkSessionLink: { kind: "side", parentID, owned: true } } : {}), ...extensions,
});
const group = (id: string, sessions: SidebarSessionItem[]): WorkspaceSessionGroup => ({
  workspace: { id, name: id, path: "/workspace", workspaceType: "local", preset: "starter" }, status: "ready", sessions,
});
const main = { workspaceId: "ws", sessionId: "main", title: "Main" };
const standalone = { workspaceId: "ws", sessionId: "existing", title: "Existing chat" };
const key = (sessionId: string, workspaceId = "ws") => workbenchSessionKey({ workspaceId, sessionId });
const inventory = [group("ws", [session("main"), session("side", "main"), session("nested", "side"), session("existing"),
  session("archive", "main", { time: { archived: 1 } }), session("orphan", "missing"),
  session("legacy", "main", { openworkSessionLink: { kind: "side", parentID: "main" } }),
  session("agent", "main", { openworkSessionLink: { kind: "sub", parentID: "main" } })]), group("other", [session("side"), session("foreign", "main")])];

function feedFor(flag: boolean, selected: string | null, attached: string[], statuses: Record<string, string> = {}, sideChatActionsEnabled = false) {
  return buildSessionFeed(inventory, {
    pinnedIds: new Set(), sideChatActionsEnabled, attachedSideChatKeys: new Set(attached.map(id => key(id))),
    ...(flag ? { parentSideChatKeys: parentSideChatKeys(inventory, {}) } : {}),
    selectedSessionId: selected, unreadIds: new Set(), workedAtById: {}, placementById: {}, statusById: statuses,
    now: 1, feedFolders: [], groupsByWorkspace: {}, groupBy: "none", sortBy: "created",
  }).sections.flatMap(({ entries }) => entries.map(({ group, session }) => key(session.id, group.workspace.id)));
}

afterEach(() => {
  useWorkbenchStore.setState({ primary: null, secondary: null, sideChats: {}, tabs: [], focusedPane: "primary" });
  usePendingConversationStore.setState({ conversations: {} });
  useSessionManagementStore.setState({ promotedSideChatIdsByWorkspace: {} });
});

describe("ownership, sidebar and Feed", () => {
  test("a full-screen side chat can start another sibling even in a large family", async () => {
    const { sideChatOwner } = await import("../src/react-app/domains/session/chat/side-chat-creation");
    const chats = [session("main"), ...Array.from({ length: 250 }, (_, i) => session(`side-${i}`, "main"))];
    const { parentById } = buildParentSideChats(chats);
    const owner = sideChatOwner({ workspaceId: "ws", sessionId: "side-249" }, parentById);
    const updated = buildParentSideChats([session("another", owner.sessionId), ...chats]);
    expect(updated.childrenOf("main")).toHaveLength(251);
    expect(updated.childrenOf("side-249")).toEqual([]);
    expect(updated.archiveOrder("main")).toHaveLength(251);
  });

  test("valid unarchived side links are workspace-scoped and independent of pane state", () => {
    const keys = parentSideChatKeys(inventory, {});
    expect([...keys]).toEqual([key("side")]);
    expect(hideParentSideChat(keys, "ws", "side")).toBe(true);
    expect(hideParentSideChat(keys, "other", "side")).toBe(false);
    expect(buildParentSideChats([session("a", "b"), session("b", "a")]).parentById.size).toBe(0);
    expect(buildParentSideChats([session("a", undefined, { time: { archived: 1 } }), session("b", "a")]).parentById.size).toBe(0);
  });

  test("historical depth-two links stay visible even when the child arrives before its parent", () => {
    const owned = buildParentSideChats([session("nested", "side"), session("side", "main"), session("main")]);
    expect([...owned.parentById]).toEqual([["side", "main"]]);
    expect(owned.childrenOf("side")).toEqual([]);
    expect(hideParentSideChat(parentSideChatKeys(inventory, {}), "ws", "nested")).toBe(false);
    expect(feedFor(true, "nested", [])).toContain(key("nested"));
  });

  test("a visible top-level chat with an unowned legacy link can still own a visible sub-row", () => {
    const owned = buildParentSideChats([
      session("main"), session("legacy", "main", { openworkSessionLink: { kind: "side", parentID: "main" } }),
      session("child", "legacy"),
    ]);
    expect([...owned.parentById]).toEqual([["child", "legacy"]]);
  });

  test("flag off keeps legacy attachment and waiting rules; flag on excludes owned chats before calculating rows", () => {
    expect(feedFor(false, "main", [])).toContain(key("side"));
    expect(feedFor(false, "main", ["existing"])).not.toContain(key("existing"));
    expect(feedFor(false, "main", ["side"], { side: "waiting" })).toContain(key("side"));
    expect(feedFor(true, "main", ["existing", "side"], { side: "waiting" })).toEqual(feedFor(true, "main", []));
    expect(feedFor(true, "main", [])).toEqual([key("main"), key("nested"), key("existing"), key("orphan"), key("legacy"), key("agent"), key("side", "other"), key("foreign", "other")]);
    expect(feedFor(true, "side", [])).not.toContain(key("side"));
    expect(inventory[0]?.sessions.map(item => item.id)).toContain("side");
  });

  test.each([
    [false, false], [true, false], [false, true], [true, true],
  ])("Feed does not conflate side actions (%s) with ownership (%s)", (actions, ownership) => {
    const rows = feedFor(ownership, "main", ["existing", "side"], {}, actions);
    expect(rows.includes(key("existing"))).toBe(actions || ownership);
    expect(rows.includes(key("side"))).toBe(actions && !ownership);
  });

  test("return-to-parent eligibility covers detached, legacy, archived-parent and 1-level depth guards", () => {
    const baseSessions = [
      session("main", undefined, { title: "Project plan" }),
      session("detached", "main", { title: "Pricing edge cases", openworkSessionLink: { kind: "side", parentID: "main" } }),
      session("owned", "main", { title: "Owned side" }),
      session("archived-parent", undefined, { title: "Old Plan", time: { archived: 1 } }),
      session("from-archived", "archived-parent", { openworkSessionLink: { kind: "side", parentID: "archived-parent" } }),
      session("deleted-parent-child", "missing", { openworkSessionLink: { kind: "side", parentID: "missing" } }),
      session("parent-with-child", "main", { openworkSessionLink: { kind: "side", parentID: "main" } }),
      session("grandchild", "parent-with-child"),
    ];
    const owned = buildParentSideChats(baseSessions);
    expect(returnToParentEligibility(baseSessions, "owned", owned)).toBeNull();
    expect(returnToParentEligibility(baseSessions, "detached", owned)).toEqual({
      eligible: true, parentId: "main", parentTitle: "Project plan",
    });
    expect(returnToParentEligibility(baseSessions, "from-archived", owned)).toEqual({
      eligible: false, parentId: "archived-parent", parentTitle: "Old Plan", disabledReason: "parent_archived",
    });
    expect(returnToParentEligibility(baseSessions, "deleted-parent-child", owned)).toBeNull();
    expect(returnToParentEligibility(baseSessions, "parent-with-child", owned)).toEqual({
      eligible: false, parentId: "main", parentTitle: "Project plan", disabledReason: "has_side_chats",
    });
  });

  test("a detached chat cannot return to a parent that is itself owned", () => {
    const sessions = [session("main"), session("side", "main"), session("detached", "side", {
      openworkSessionLink: { kind: "side", parentID: "side" },
    })];
    expect(returnToParentEligibility(sessions, "detached", buildParentSideChats(sessions))).toBeNull();
    expect(returnToParentEligibility(sessions, "detached", buildParentSideChats(sessions, { promoted: ["side"] })))
      .toMatchObject({ eligible: true, parentId: "side" });
  });

  test("closed child work, failure and approval roll up with the correct priority", () => {
    const roll = (main: string, side: string, nested: string) => rollUpParentSideChatAttention(inventory, {}, { main, side, nested, existing: "waiting", archive: "waiting" });
    expect(roll("idle", "responding", "idle").statusById.main).toBe("thinking");
    expect(roll("responding", "error", "idle").statusById.main).toBe("responding");
    expect(roll("idle", "error", "idle").statusById.main).toBe("error");
    expect(roll("error", "thinking", "idle").statusById.main).toBe("thinking");
    expect(roll("responding", "idle", "waiting").sourceByParent.has("main")).toBe(false);
    expect(roll("responding", "idle", "waiting").statusById).toMatchObject({ main: "responding", nested: "waiting" });
    expect(roll("error", "waiting", "idle").statusById.main).toBe("waiting");
    expect(roll("waiting", "error", "idle").sourceByParent.has("main")).toBe(false);
    expect(roll("idle", "idle", "idle").statusById.main).toBe("idle");
  });

  test("a side chat with only background work keeps its parent busy in both sidebar modes", () => {
    const sessions = [session("main"), session("side", "main")];
    const groups = [group("ws", sessions)];
    const select = createWorkspaceSessionAttentionSelector();
    const attached = { [key("main")]: [{ workspaceId: "ws", sessionId: "side", title: "Side" }] };
    const displayed = (working: ReadonlySet<string>) => Object.fromEntries([...select(sessions, { remoteWorking: working })]
      .map(([id, attention]) => [id, sessionAttentionSidebarStatus(attention)]));
    const active = displayed(new Set(["side"]));
    expect(active).toEqual({ main: "idle", side: "thinking" });
    expect(withSideChatActivity(active, attached, groups).main).toBe("thinking");
    expect(rollUpParentSideChatAttention(groups, {}, active).statusById.main).toBe("thinking");
    const settled = displayed(new Set());
    expect(withSideChatActivity(settled, attached, groups).main).toBe("idle");
    expect(rollUpParentSideChatAttention(groups, {}, settled).statusById.main).toBe("idle");
  });

  test("pre-flag links, pins and grouped owned chats stay independent; runtime statuses are never mutated", () => {
    const exclusions = { pinned: ["side"], groups: { ws: { assignments: { nested: "folder" } } } };
    expect(parentSideChatKeys(inventory, exclusions).size).toBe(0);
    const sessions = inventory[0]?.sessions ?? [];
    expect(buildParentSideChats(sessions, { pinned: ["side"], assignments: { nested: "folder" } }).archiveOrder("main")).toEqual([]);
    const runtime = Object.freeze({ main: "responding", side: "waiting", existing: "error" });
    const display = rollUpParentSideChatAttention(inventory, {}, runtime);
    expect(display.statusById).toMatchObject({ main: "waiting", existing: "error" });
    expect(display.sourceByParent.has("existing")).toBe(false);
    expect(runtime.main).toBe("responding");
    const feed = buildSessionFeed(inventory, {
      pinnedIds: new Set(), attachedSideChatKeys: new Set(), selectedSessionId: "main",
      parentSideChatKeys: parentSideChatKeys(inventory, {}), sideChatErrorParentIds: new Set(["main"]),
      unreadIds: new Set(), workedAtById: {}, placementById: {}, statusById: { main: "error", existing: "error" },
      now: 1, feedFolders: [], groupsByWorkspace: {}, groupBy: "activity", sortBy: "created",
    });
    expect(feed.sections.find(section => section.section === "active")?.entries.map(entry => entry.session.id)).toEqual(["main"]);
    expect(feed.sections.find(section => section.section === "inactive")?.entries.map(entry => entry.session.id)).toContain("existing");
  });

  test("promotion survives store rehydration and removes that branch from its former parent's archive set", async () => {
    const store = useSessionManagementStore;
    store.getState().promoteSideChat("ws", "side");
    const saved = localStorage.getItem("openwork.react.sessionManagement");
    expect(saved).toContain('"promotedSideChatIdsByWorkspace":{"ws":["side"]}');
    store.setState({ promotedSideChatIdsByWorkspace: {} });
    if (saved) localStorage.setItem("openwork.react.sessionManagement", saved);
    await store.persist.rehydrate();
    const promoted = store.getState().promotedSideChatIdsByWorkspace;
    expect([...parentSideChatKeys(inventory, { promoted })]).toEqual([key("nested")]);
    const sessions = inventory[0]?.sessions ?? [];
    expect(buildParentSideChats(sessions).archiveOrder("main")).toEqual(["side"]);
    expect(buildParentSideChats(sessions, { promoted: promoted.ws }).archiveOrder("main")).toEqual([]);
    expect(buildParentSideChats(sessions, { promoted: promoted.ws }).archiveOrder("side")).toEqual(["nested"]);
  });
});

test("the first send writes a native side link; the legacy engine never creates an unlinked substitute", async () => {
  const baseUrl = "http://localhost:14444";
  const endpoint = {
    baseUrl, token: "fixture", workspaceId: "ws", client: createOpenworkServerClient({ baseUrl }),
    mountedBaseUrl: baseUrl, opencodeBaseUrl: baseUrl,
  };
  const engineStatus = { enabled: true, chatRouting: true, running: true, mirroredProviderIds: [], skippedProviderIds: [], catalogModelIds: [] };
  const writes: unknown[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path === "/experimental/engine-v2-preview/status") return Response.json(engineStatus);
    if (path === "/opencode2/api/session" && request.method === "POST") {
      const body = await request.json();
      writes.push(body);
      return Response.json({ data: { id: "new-side", title: "Side chat", metadata: body.metadata } });
    }
    throw new Error(`Unexpected request ${request.method} ${path}`);
  });
  try {
    const link = { kind: "side" as const, parentID: "main", owned: true as const };
    const created = await createRouteSessionOnEngine(endpoint, "/workspace", link, { requireSideChatLink: true });
    expect(created.session).toMatchObject({ id: "new-side", openworkSessionLink: link });
    expect(writes).toEqual([{ location: { directory: "/workspace" }, metadata: { openworkSessionLink: link } }]);
    engineStatus.enabled = engineStatus.chatRouting = false;
    await expect(createRouteSessionOnEngine(endpoint, "/workspace", link, { requireSideChatLink: true })).rejects.toThrow("doesn’t support linked side chats");
    expect(writes).toHaveLength(1);
  } finally {
    fetchSpy.mockRestore();
  }
});

test("v2 detach and return preserve the link and unrelated metadata", async () => {
  const { createClientV2 } = await import("../src/app/lib/opencode-v2-adapter");
  let metadata: unknown = { openworkSessionLink: { kind: "side", parentID: "main", owned: true }, unrelated: { keep: true } };
  const writes: unknown[] = [];
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.method === "PATCH") {
      const body = await request.json();
      writes.push(body);
      metadata = body.metadata;
      return new Response(null, { status: 204 });
    }
    return Response.json({ data: { metadata } });
  });
  try {
    const client = createClientV2("http://localhost:14444/opencode2", "/workspace", { token: "fixture" });
    await client.clearSessionSideChatOwnership("side", "main");
    await client.clearSessionSideChatOwnership("side", "main");
    await client.restoreSessionSideChatOwnership("side", "main");
    await client.restoreSessionSideChatOwnership("side", "main");
    await expect(client.restoreSessionSideChatOwnership("side", "other")).rejects.toThrow("no longer has that parent");
    expect(writes).toEqual([
      { metadata: { openworkSessionLink: { kind: "side", parentID: "main" }, unrelated: { keep: true } } },
      { metadata: { openworkSessionLink: { kind: "side", parentID: "main", owned: true }, unrelated: { keep: true } } },
    ]);
    const store = useSessionManagementStore.getState();
    store.promoteSideChat("ws", "side");
    store.promoteSideChat("ws", "stale");
    store.pruneSideChatPromotions("ws", new Set(["side"]));
    expect(useSessionManagementStore.getState().promotedSideChatIdsByWorkspace.ws).toEqual(["side"]);
    store.pruneSideChatPromotions("ws", new Set());
    expect(useSessionManagementStore.getState().promotedSideChatIdsByWorkspace.ws).toBeUndefined();
  } finally { fetchSpy.mockRestore(); }
});

describe("closing split panes", () => {
  test.each([
    { parentSideChats: true, sideChatActions: false },
    { parentSideChats: false, sideChatActions: true },
    { parentSideChats: true, sideChatActions: true },
  ])("opening a draft never creates a session; close clears the draft with $parentSideChats / $sideChatActions", (flags) => {
    useWorkbenchStore.setState({ tabs: [main], primary: main });
    const navigate = mock(() => {});
    const destination = { workspaceId: "ws", parent: main };
    openNewSessionDraft(destination, navigate);
    const draft = useWorkbenchStore.getState().secondary;
    if (!draft?.draftDestination) throw new Error("Expected a side draft");
    expect(navigate).not.toHaveBeenCalled();
    expect(usePendingConversationStore.getState().conversations).toEqual({});
    const owner = newSessionDraftOwnerKey("local", destination);
    if (!owner) throw new Error("Expected a draft owner");
    useComposerStateStore.getState().setDraft(owner, "Never sent");
    saveSessionDraft("local", "ws", draft.sessionId, { text: "Never sent", mode: "prompt" });
    expect(hasSideChatDraftContent(draft, "local")).toBe(true);
    expect(closeSideChatPane(draft, { ...flags, draftScope: "local" })).toBe(true);
    expect(getSessionDraft("local", "ws", draft.sessionId)).toBeNull();
    expect(useComposerStateStore.getState().sessions[owner]).toBeUndefined();
    expect(useWorkbenchStore.getState().tabs).toEqual([main]);
    expect(workbenchSideChatsOf(useWorkbenchStore.getState(), main)).toEqual([]);
  });

  test("starting a draft replaces a saved pane, but a dirty or creating draft is retained", () => {
    useWorkbenchStore.setState({ tabs: [main, standalone], primary: main });
    const store = useWorkbenchStore.getState();
    store.setSideChat(main, standalone);
    const destination = { workspaceId: "ws", parent: main };
    const options = sidePaneOpenOptions(true, "local");
    openNewSessionDraft(destination, () => {}, options);
    const draft = useWorkbenchStore.getState().secondary!;
    expect(workbenchSideChatsOf(useWorkbenchStore.getState(), main)).toEqual([draft]);
    expect(draft.draftDestination).toEqual(destination);
    saveSessionDraft("local", "ws", draft.sessionId, { text: "Unfinished", mode: "prompt" });
    store.openSideChatForOwner(main, standalone, options);
    expect(workbenchSideChatsOf(useWorkbenchStore.getState(), main)).toEqual([draft, standalone]);
    expect(getSessionDraft("local", "ws", draft.sessionId)?.text).toBe("Unfinished");
    closeSideChatPane(draft, { parentSideChats: false, sideChatActions: true, draftScope: "local" });
    const pending = beginPendingConversation({ scope: "local", destination, submitted: { draft: "Send", attachments: [], mentions: {}, pasteParts: [], revertMessageId: null } });
    const creating = { ...draft, pendingConversationId: pending.id };
    store.openSideChatForOwner(main, creating, options);
    store.openSideChatForOwner(main, standalone, options);
    expect(workbenchSideChatsOf(useWorkbenchStore.getState(), main)).toEqual([creating, standalone]);
  });

  test("a submitted side chat cannot be discarded mid-creation", () => {
    const destination = { workspaceId: "ws", parent: main };
    const pending = beginPendingConversation({ scope: "local", destination, submitted: { draft: "Send", attachments: [], mentions: {}, pasteParts: [], revertMessageId: null } });
    const draft = { workspaceId: "ws", sessionId: "draft", draftDestination: destination, pendingConversationId: pending.id };
    useWorkbenchStore.setState({ primary: main, tabs: [main, draft], sideChats: { [key("main")]: [draft] }, secondary: draft });
    expect(closeSideChatPane(draft, { parentSideChats: true, draftScope: "local" })).toBe(false);
    expect(useWorkbenchStore.getState().secondary).toBe(draft);
  });

  test("a stale focused side pane cannot fall back to archiving the route's new main chat", async () => {
    const { toggleWorkbenchArchive } = await import("../src/react-app/domains/session/chat/workbench-archive-shortcut");
    useWorkbenchStore.setState({ primary: main, secondary: standalone, focusedPane: "secondary" });
    const toggleMain = mock(() => {});
    const archiveSide = mock(() => {});
    toggleWorkbenchArchive({ sideChatActions: true, main: { ...main, sessionId: "other-route" }, toggleMain, archiveSide,
      archivedInWorkspace: () => false });
    expect(toggleMain).not.toHaveBeenCalled();
    expect(archiveSide).not.toHaveBeenCalled();
  });

  test("closing a standalone split only removes its pane, not its tab or Feed row", () => {
    useWorkbenchStore.setState({ tabs: [main, standalone], primary: main });
    useWorkbenchStore.getState().setSideChat(main, standalone);
    expect(closeSideChatPane(standalone, { parentSideChats: true })).toBe(true);
    expect(useWorkbenchStore.getState().tabs).toEqual([main, standalone]);
    expect(useWorkbenchStore.getState().secondary).toBeNull();
    expect(feedFor(true, "main", [])).toContain(key("existing"));
  });
});


test("unpromoting one side chat keeps unrelated local promotions", () => {
  const store = useSessionManagementStore.getState();
  store.promoteSideChat("ws", "one");
  store.promoteSideChat("ws", "two");
  store.promoteSideChat("other", "one");
  store.unpromoteSideChat("ws", "one");
  expect(useSessionManagementStore.getState().promotedSideChatIdsByWorkspace).toEqual({ ws: ["two"], other: ["one"] });
  store.unpromoteSideChat("ws", "two");
  expect(useSessionManagementStore.getState().promotedSideChatIdsByWorkspace).toEqual({ other: ["one"] });
});

test("Undo queues behind detach even when detach fails, but other workspaces proceed independently", async () => {
  const queue = new Map<string, Promise<void>>();
  const entries: string[] = [];
  const ready = Promise.withResolvers<void>();
  const detach = enqueueSideChatOwnershipWrite(queue, key("side"), async () => {
    entries.push("detach");
    await ready.promise;
    throw new Error("Offline");
  });
  const undo = enqueueSideChatOwnershipWrite(queue, key("side"), async () => { entries.push("undo"); });
  await enqueueSideChatOwnershipWrite(queue, key("side", "elsewhere"), async () => { entries.push("other workspace"); });
  expect(entries).toEqual(["detach", "other workspace"]);
  ready.resolve();
  await expect(detach).rejects.toThrow("Offline");
  await undo;
  expect(entries).toEqual(["detach", "other workspace", "undo"]);
  expect(queue.size).toBe(0);
});

test("a blocked Return to parent remains visible with its reason", () => {
  expect(returnToParentMenuProps({ eligible: false, parentId: "main", parentTitle: "Plan", disabledReason: "parent_archived" }, () => {}))
    .toMatchObject({ returnToParentLabel: "Return to Plan", returnToParentDisabledReason: "Parent chat is archived" });
});

test("returning from Settings restores the unassigned composer only to its owner", () => {
  const pending = { workspaceId: "" };
  const owner = newSessionDraftOwnerKey("person-a/org-a", pending);
  expect(owner).toBeTruthy();
  const store = useComposerStateStore.getState();
  store.setDraft(owner, "Unsent");
  const read = (scope: string | null, workspaceId = "") =>
    useComposerStateStore.getState().sessions[newSessionDraftOwnerKey(scope, { workspaceId })]?.draft;
  expect(read("person-a/org-a")).toBe("Unsent");
  expect(read("person-b/org-a")).toBeUndefined();
  expect(read("person-a/org-b")).toBeUndefined();
  expect(read("local")).toBeUndefined();
  expect(newSessionDraftOwnerKey(null, pending)).toBe("");
  expect(read("person-a/org-a", "unassigned")).toBeUndefined();
  expect(getSessionDraft("person-a/org-a", "", "new")).toBeFalsy();
  store.clearSession(owner);
  expect(read("person-a/org-a")).toBeUndefined();
});

test("assigning the first workspace moves the draft once and refuses to overwrite an existing draft", async () => {
  const { moveNewSessionDraft } = await import("../src/react-app/domains/session/chat/move-new-session-draft");
  const { newSessionDraftSlot } = await import("../src/react-app/domains/session/chat/new-session-destination");
  const { clearSessionDraft } = await import("../src/react-app/domains/session/sync/draft-store");
  const source = { workspaceId: "" };
  const target = { workspaceId: "studio" };
  const scope = "person-a/org-a";
  const from = newSessionDraftOwnerKey(scope, source);
  const to = newSessionDraftOwnerKey(scope, target);
  const store = useComposerStateStore.getState();
  store.setDraft(from, "First draft");
  store.setDraft(to, "Already here");
  const move = () => moveNewSessionDraft(scope, source, target, useComposerStateStore.getState().sessions[from]!);
  expect(move).toThrow("Destination already has a draft");
  expect(useComposerStateStore.getState().sessions[from]?.draft).toBe("First draft");
  expect(useComposerStateStore.getState().sessions[to]?.draft).toBe("Already here");
  store.clearSession(to);
  move();
  expect(useComposerStateStore.getState().sessions[from]).toBeUndefined();
  expect(useComposerStateStore.getState().sessions[to]?.draft).toBe("First draft");
  expect(getSessionDraft(scope, target.workspaceId, newSessionDraftSlot(target))?.text).toBe("First draft");
  store.clearSession(to);
  clearSessionDraft(scope, target.workspaceId, newSessionDraftSlot(target));
});
