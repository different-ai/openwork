import { expect, test } from "bun:test";
import {
  artifactConversationReadyEndpoint, artifactConversationTargetKey, artifactConversationTargetsOpenRoute,
  checkArtifactConversationEngine, createArtifactConversation, isSelectedArtifactConversation, sameArtifactConversationConnection,
} from "./artifact-conversation";

function fixture() {
  const conversation = createArtifactConversation<{ id: string }>();
  const events: string[] = [];
  let current = true;
  let fault = "";
  let state = "idle";
  let createdNotices = 0;
  const input = {
    targetKey: "principal/workspace/endpoint",
    blocker: null,
    prompt: "Original starter ",
    onCreated: () => { createdNotices += 1; },
    isCurrent: () => current,
    onStateChange: (next: string) => { state = next; },
    prepare: async () => {
      events.push("probe");
      if (fault === "probe") throw new Error("probe failed");
      return async () => {
        events.push("create");
        if (fault === "create") throw new Error("reply lost");
        return { id: "ses_fixture" };
      };
    },
    hasDraftConflict: () => fault === "conflict",
    saveDraft: (session: { id: string }, prompt: string): "saved" | "conflict" | "unavailable" => {
      events.push(`draft:${session.id}:${prompt}`);
      return fault === "draft" ? "unavailable" : fault === "conflict" ? "conflict" : "saved";
    },
    open: (session: { id: string }) => {
      events.push(`open:${session.id}`);
      if (fault === "navigation") throw new Error("navigation failed");
    },
  };
  return { conversation, input, events, createdNotices: () => createdNotices, fault: (next: string) => { fault = next; }, stale: () => { current = false; }, state: () => state };
}

test("blocked readiness never queues a create; readiness needs an intentional click", async () => {
  const f = fixture();
  await expect(f.conversation.start({ ...f.input, blocker: "Loading workspace…" })).rejects.toThrow("Loading workspace");
  expect(f.events).toEqual([]);
  await Promise.resolve();
  expect(f.events).toEqual([]);
  await f.conversation.start(f.input);
  expect(f.events).toEqual(["probe", "create", "draft:ses_fixture:Original starter ", "open:ses_fixture"]);
});

test("a failed routing read is pre-create and permits a deliberate fresh attempt", async () => {
  const f = fixture(); f.fault("probe");
  await expect(f.conversation.start(f.input)).rejects.toThrow("No conversation was created");
  expect(f.events).toEqual(["probe"]);
  expect(f.state()).toBe("failed");
  f.fault(""); await f.conversation.start(f.input);
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
});

for (const fault of ["draft", "conflict", "navigation"]) test(`known-ID ${fault} repair never creates a second session or replaces the starter`, async () => {
  const f = fixture(); f.fault(fault);
  await expect(f.conversation.start(f.input)).rejects.toThrow("Conversation created");
  expect(f.state()).toBe("handoff");
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
  f.fault(""); await f.conversation.start({ ...f.input, prompt: "Do not replace the original" });
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
  expect(f.events.filter((event) => event === "probe")).toHaveLength(1);
  expect(f.events).not.toContain("draft:ses_fixture:Do not replace the original");
  expect(f.createdNotices()).toBe(1);
  expect(f.events.at(-1)).toBe("open:ses_fixture");
});

test("navigation repair rechecks the draft rather than opening a newly conflicting starter", async () => {
  const f = fixture(); f.fault("navigation");
  await expect(f.conversation.start(f.input)).rejects.toThrow("Conversation created");
  f.fault("conflict");
  await expect(f.conversation.start(f.input)).rejects.toThrow("Conversation created");
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
  expect(f.events.filter((event) => event === "open:ses_fixture")).toHaveLength(1);
  expect(f.state()).toBe("handoff");
});

test("an ambiguous create is not automatically or manually replayed", async () => {
  const f = fixture(); f.fault("create");
  await expect(f.conversation.start(f.input)).rejects.toThrow("may have been created");
  expect(f.state()).toBe("unknown");
  f.fault("");
  await expect(f.conversation.start(f.input)).rejects.toThrow("may have been created");
  expect(f.events).toEqual(["probe", "create"]);
});

test("a changed target after routing prevents the POST", async () => {
  const f = fixture();
  const prepare = f.input.prepare;
  await f.conversation.start({ ...f.input, prepare: async () => { const create = await prepare(); f.stale(); return create; } });
  expect(f.conversation.stateFor(f.input.targetKey)).toBe("waiting");
  expect(f.events).toEqual(["probe"]);
});

test("a changed target after create retains the ID without draft or navigation", async () => {
  const f = fixture();
  await expect(f.conversation.start({ ...f.input, prepare: async () => async () => { f.events.push("create"); f.stale(); return { id: "ses_fixture" }; } })).rejects.toThrow("Conversation created");
  expect(f.state()).toBe("handoff");
  expect(f.events).toEqual(["create"]);
  await expect(f.conversation.start(f.input)).rejects.toThrow("Conversation created");
  expect(f.conversation.stateFor("other-principal/workspace/endpoint")).toBe("idle");
  expect(f.events).toEqual(["create"]);
});

test("a navigation dispatch does not release the known ID until its matching route is confirmed", async () => {
  const f = fixture();
  expect(f.conversation.confirmOpened(f.input.targetKey, () => true)).toBe(false);
  await f.conversation.start(f.input);
  expect(f.state()).toBe("created");
  expect(f.conversation.confirmOpened("another-workspace", () => true)).toBe(false);
  expect(f.conversation.confirmOpened(f.input.targetKey, () => false)).toBe(false);
  await f.conversation.start(f.input);
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
  expect(f.conversation.confirmOpened(f.input.targetKey, (session) => session.id === "ses_fixture")).toBe(true);
  await f.conversation.start(f.input);
  expect(f.events.filter((event) => event === "create")).toHaveLength(2);
});

for (const userAction of ["cleared", "sent"]) test(`an unacknowledged open never restores a starter the user ${userAction}`, async () => {
  const f = fixture();
  let draft = "";
  const submitted: string[] = [];
  const opened: string[] = [];
  const input = {
    ...f.input,
    saveDraft: (_session: { id: string }, text: string): "saved" => { draft = text; return "saved"; },
    open: ({ id }: { id: string }) => { opened.push(id); },
  };
  await f.conversation.start(input);
  expect(draft).toBe(f.input.prompt);
  expect(f.conversation.stateFor(input.targetKey)).toBe("created");
  if (userAction === "sent") submitted.push(draft);
  draft = "";
  await f.conversation.start(input);
  expect(opened).toEqual(["ses_fixture", "ses_fixture"]);
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
  expect(submitted).toEqual(userAction === "sent" ? [f.input.prompt] : []);
  expect(draft).toBe("");
});

test("two simultaneous clicks share one in-flight create", async () => {
  const f = fixture();
  await Promise.all([f.conversation.start(f.input), f.conversation.start(f.input)]);
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
});

for (const fault of ["create", "conflict"]) test(`${fault} recovery does not block another target or permit replay on return`, async () => {
  const f = fixture();
  f.fault(fault);
  await expect(f.conversation.start(f.input)).rejects.toThrow();
  f.fault("");
  await f.conversation.start({ ...f.input, targetKey: "another account or workspace" });
  expect(f.events.filter((event) => event === "create")).toHaveLength(2);
  if (fault === "create") {
    await expect(f.conversation.start(f.input)).rejects.toThrow("may have been created");
  } else {
    await f.conversation.start(f.input);
  }
  expect(f.events.filter((event) => event === "create")).toHaveLength(2);
});

for (const fault of ["conflict", "draft"]) test(`a scoped sidebar open clears ${fault} recovery without writing the starter`, async () => {
  const f = fixture();
  f.fault(fault);
  await expect(f.conversation.start(f.input)).rejects.toThrow("Conversation created");
  expect(f.conversation.confirmOpened("another account or workspace", () => true)).toBe(false);
  expect(f.conversation.confirmOpened(f.input.targetKey, () => false)).toBe(false);
  expect(f.conversation.confirmOpened(f.input.targetKey, (session) => session.id === "ses_fixture")).toBe(true);
  expect(f.events.filter((event) => event.startsWith("draft:"))).toHaveLength(1);
  expect(f.events.filter((event) => event.startsWith("open:"))).toHaveLength(0);
  expect(f.conversation.stateFor(f.input.targetKey)).toBe("idle");
});

test("a proven pre-admission rejection releases only that target for an explicit retry", async () => {
  const f = fixture();
  f.fault("create");
  const known = new Error("explicit rejection");
  await expect(f.conversation.start({ ...f.input, notAdmitted: (error) => error === known,
    prepare: async () => async () => { f.events.push("create"); throw known; },
  })).rejects.toThrow("No conversation was created");
  expect(f.conversation.stateFor(f.input.targetKey)).toBe("failed");
  expect(f.events).toEqual(["create"]);
  f.fault("");
  await f.conversation.start(f.input);
  expect(f.events.filter((event) => event === "create")).toHaveLength(2);
});

test("a failure reset belongs to the observed failed attempt, never its replacement", async () => {
  const f = fixture();
  f.fault("probe");
  await expect(f.conversation.start(f.input)).rejects.toThrow("No conversation was created");
  const staleReset = f.conversation.failureResetFor(f.input.targetKey);
  await expect(f.conversation.start(f.input)).rejects.toThrow("No conversation was created");
  expect(staleReset?.()).toBe(false);
  expect(f.conversation.stateFor(f.input.targetKey)).toBe("failed");
  expect(f.conversation.failureResetFor(f.input.targetKey)?.()).toBe(true);
  expect(f.conversation.stateFor(f.input.targetKey)).toBe("idle");
});

test("an outstanding create blocks only its own target, including after switching back", async () => {
  const f = fixture();
  const first = Promise.withResolvers<{ id: string }>();
  const entered = Promise.withResolvers<void>();
  const start = f.conversation.start({ ...f.input,
    prepare: async () => () => { entered.resolve(); return first.promise; },
  });
  const failed = start.catch((error: unknown) => error);
  await entered.promise;
  await f.conversation.start({ ...f.input, targetKey: "another workspace" });
  expect(f.conversation.stateFor(f.input.targetKey)).toBe("creating");
  first.reject(new TypeError("response lost"));
  expect(await failed).toEqual(new Error("A conversation may have been created. Check your workspace conversations. New artifact won’t try again here because it could create a duplicate."));
  expect(f.conversation.stateFor(f.input.targetKey)).toBe("unknown");
  expect(f.conversation.stateFor("another workspace")).toBe("created");
  await expect(f.conversation.start(f.input)).rejects.toThrow("may have been created");
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
});

const endpoint = { baseUrl: "http://workspace.test", mountedBaseUrl: "http://workspace.test/workspace/one", opencodeBaseUrl: "http://workspace.test/workspace/one/opencode2", workspaceId: "remote-one", token: "first" };
const selectedSession = { id: "ses_fixture", directory: "/workspace/one", time: { created: 42 } };
const selection = { created: { endpoint, session: selectedSession }, endpoint, workspaceId: "one", routeWorkspaceId: "one", selectedSession, verified: false };

test("recovery key follows the principal and workspace, independent from rotating credentials", () => {
  expect(artifactConversationTargetKey("alice", "one")).not.toBe(artifactConversationTargetKey("bob", "one"));
  expect(artifactConversationTargetKey("alice", "one")).not.toBe(artifactConversationTargetKey("alice", "two"));
  expect(artifactConversationTargetKey("a,b", "c")).not.toBe(artifactConversationTargetKey("a", "b,c"));
  expect(sameArtifactConversationConnection(endpoint, { ...endpoint, token: "second" })).toBe(false);
});

test("sidebar confirmation needs the exact selected session in the original runtime route", () => {
  expect(isSelectedArtifactConversation(selection)).toBe(true);
  expect(isSelectedArtifactConversation({ ...selection, routeWorkspaceId: "another" })).toBe(false);
  expect(isSelectedArtifactConversation({ ...selection, selectedSession: undefined })).toBe(false);
  expect(isSelectedArtifactConversation({ ...selection, selectedSession: { ...selectedSession, time: { created: 43 } } })).toBe(false);
  expect(isSelectedArtifactConversation({ ...selection, selectedSession: { ...selectedSession, directory: "/other" } })).toBe(false);
  expect(isSelectedArtifactConversation({ ...selection, endpoint: { ...endpoint, opencodeBaseUrl: `${endpoint.mountedBaseUrl}/opencode` }, verified: true })).toBe(false);
  expect(isSelectedArtifactConversation({ ...selection, endpoint: { ...endpoint, workspaceId: "another" }, verified: true })).toBe(false);
  expect(isSelectedArtifactConversation({ ...selection, endpoint: { ...endpoint, token: "second" } })).toBe(false);
  expect(isSelectedArtifactConversation({ ...selection, endpoint: { ...endpoint, token: "second" }, verified: true })).toBe(true);
});

test("the first usable session client must match the authenticated mounted endpoint", () => {
  expect(artifactConversationReadyEndpoint(endpoint, null, true, false)).toBeNull();
  expect(artifactConversationReadyEndpoint(endpoint, endpoint, false, false)).toBeNull();
  expect(artifactConversationReadyEndpoint(endpoint, { ...endpoint, token: "new" }, true, false)).toBeNull();
  expect(artifactConversationReadyEndpoint(endpoint, endpoint, true, false)).toBe(endpoint);
  expect(artifactConversationReadyEndpoint(endpoint, endpoint, false, true)).toBe(endpoint);
});

test("a confirmed V1/V2 mismatch requests a routing refresh but never replays or posts", async () => {
  const f = fixture();
  let refreshes = 0;
  const refresh = () => { refreshes += 1; };
  const v1 = { ...endpoint, opencodeBaseUrl: `${endpoint.mountedBaseUrl}/opencode` };
  const input = { ...f.input, isCurrent: () => checkArtifactConversationEngine(endpoint, v1, refresh) };
  await f.conversation.start(input);
  expect(refreshes).toBe(1);
  expect(f.events).toEqual(["probe"]);
  expect(f.conversation.stateFor(f.input.targetKey)).toBe("waiting");
  expect(checkArtifactConversationEngine(endpoint, { ...v1, token: "other" }, refresh)).toBe(false);
  expect(refreshes).toBe(1);
  await f.conversation.start({ ...input, isCurrent: () => checkArtifactConversationEngine(endpoint, endpoint, refresh) });
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
});

test("a matching conversation opened before the response never receives a late starter", async () => {
  const f = fixture();
  const open = { workspaceId: "one", routeWorkspaceId: "one", selectedSessionId: "ses_fixture" };
  await expect(f.conversation.start({ ...f.input,
    isCurrent: (created) => !created || !artifactConversationTargetsOpenRoute({ ...open, sessionId: created.id }),
  })).rejects.toThrow("Conversation created");
  expect(f.events).toEqual(["probe", "create"]);
  expect(f.conversation.confirmOpened(f.input.targetKey, () => isSelectedArtifactConversation(selection))).toBe(true);
  expect(f.conversation.stateFor(f.input.targetKey)).toBe("idle");
  expect(f.events).toEqual(["probe", "create"]);
});
