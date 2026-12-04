import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ArtifactCreateButton, ArtifactCreateNotice, artifactCreatePresentation } from "./artifact-create-controls";
import { createArtifactConversation, type ArtifactConversationState } from "./artifact-conversation";

function render(state: ArtifactConversationState, blocker: string | null = null) {
  const presentation = artifactCreatePresentation(state, blocker, false);
  return renderToStaticMarkup(<>
    <ArtifactCreateButton presentation={presentation} placement="header" onClick={() => {}} />
    <ArtifactCreateButton presentation={presentation} placement="empty" onClick={() => {}} />
    <ArtifactCreateNotice presentation={presentation} />
  </>);
}

const count = (html: string, text: string) => html.split(text).length - 1;

test("both shortcuts wait, then enable on release without a stale readiness alert", () => {
  const loading = render("failed", "Loading workspace…");
  expect(count(loading, ' disabled=""')).toBe(2);
  expect(loading).toContain('role="status"');
  expect(loading).toContain("Loading workspace…");
  expect(loading).not.toContain('role="alert"');
  expect(loading).toContain(">New artifact</button>");
  expect(loading).toContain(">Create an artifact</button>");
  const ready = render("idle");
  expect(ready).not.toContain(' disabled=""');
  expect(ready).not.toContain('role="status"');
  expect(ready).not.toContain('role="alert"');
});

test("an unknown outcome stays disabled without wording that offers a retry", () => {
  const unknown = render("unknown", "Loading workspace…");
  expect(count(unknown, ' disabled=""')).toBe(2);
  expect(count(unknown, 'role="alert"')).toBe(1);
  expect(unknown).not.toContain('role="status"');
  expect(unknown).toContain("Check your workspace conversations");
  expect(unknown).not.toContain("Open conversation");
  expect(unknown).not.toContain("Try New artifact again");
});

test("a known conflict offers the same conversation until a matching sidebar open removes the alert", async () => {
  const controller = createArtifactConversation<{ id: string }>();
  const start = {
    targetKey: "workspace one", blocker: null, prompt: "Starter", isCurrent: () => true,
    onStateChange: () => {}, prepare: async () => async () => ({ id: "ses_one" }),
    hasDraftConflict: () => true,
    saveDraft: (): "conflict" => "conflict", open: () => { throw new Error("A conflict must not navigate"); },
  };
  await expect(controller.start(start)).rejects.toThrow("Conversation created");
  const handoff = render(controller.stateFor(start.targetKey));
  expect(count(handoff, ">Open conversation</button>")).toBe(2);
  expect(count(handoff, 'role="alert"')).toBe(1);
  expect(handoff).toContain("may not have been saved");
  expect(handoff).not.toContain(' disabled=""');
  const blocked = render(controller.stateFor(start.targetKey), "Return to the original connection.");
  expect(count(blocked, ' disabled=""')).toBe(2);
  expect(count(blocked, ">Open conversation</button>")).toBe(2);
  expect(blocked).toContain('role="status"');
  expect(blocked).not.toContain('role="alert"');
  expect(render(controller.stateFor("workspace two"))).toBe(render("idle"));
  expect(controller.confirmOpened(start.targetKey, (value) => value.id === "ses_one")).toBe(true);
  expect(render(controller.stateFor(start.targetKey))).toBe(render("idle"));
});
