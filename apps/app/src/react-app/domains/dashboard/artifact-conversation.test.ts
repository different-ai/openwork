import { expect, test } from "bun:test";
import { createArtifactConversation } from "./artifact-conversation";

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
  expect(f.state()).toBe("idle");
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
  await expect(f.conversation.start({ ...f.input, prepare: async () => { const create = await prepare(); f.stale(); return create; } })).rejects.toThrow("No conversation was created");
  expect(f.events).toEqual(["probe"]);
});

test("a changed target after create retains the ID without draft or navigation", async () => {
  const f = fixture();
  await expect(f.conversation.start({ ...f.input, prepare: async () => async () => { f.events.push("create"); f.stale(); return { id: "ses_fixture" }; } })).rejects.toThrow("Conversation created");
  expect(f.state()).toBe("handoff");
  expect(f.events).toEqual(["create"]);
  await expect(f.conversation.start({ ...f.input, targetKey: "other-principal/workspace/endpoint" })).rejects.toThrow("original workspace");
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

test("two simultaneous clicks share one in-flight create", async () => {
  const f = fixture();
  await Promise.all([f.conversation.start(f.input), f.conversation.start(f.input)]);
  expect(f.events.filter((event) => event === "create")).toHaveLength(1);
});
