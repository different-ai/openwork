import { describe, expect, test } from "bun:test";
import type { SessionReferenceCandidate } from "../src/components/chat/session-reference";
import type { ComputerPickerRow } from "../src/react-app/domains/session/surface/composer/computer-picker-model";
import {
  inlineMentionSuggestions,
  type MentionItem,
  type PersonalAgentMentionCandidate,
} from "../src/react-app/domains/session/surface/composer/mention-suggestions";

function computer(id: string, name: string, overrides: Partial<ComputerPickerRow> = {}): ComputerPickerRow {
  return {
    id,
    name,
    kind: "desktop",
    type: "mac",
    group: "recent",
    description: "Online",
    differentiator: null,
    selected: false,
    disabled: false,
    reason: null,
    online: true,
    ...overrides,
  };
}

const studio = computer("studio", "Studio Mac");
const travel = computer("travel", "Travel MacBook");
const build = computer("build", "Build box", { group: "inactive" });
const scratch = computer("scratch", "Scratch VM", { group: "inactive" });
const personalAgents: PersonalAgentMentionCandidate[] = [{ id: "personal-review", name: "Review notes" }];
const items: MentionItem[] = [
  { id: "agent:review", kind: "agent", label: "Review", value: "review" },
  { id: "file:notes", kind: "file", label: "notes.txt", value: "notes.txt" },
];
const tasks: SessionReferenceCandidate[] = [
  { workspaceId: "ws_notes", workspaceTitle: "Notes", sessionId: "ses_notes", title: "Review notes", updatedAt: 1 },
];

function search(computers: readonly ComputerPickerRow[], query = "") {
  return inlineMentionSuggestions([], [], query, undefined, [], undefined, computers);
}

describe("computer mentions", () => {
  test("places computers after personal agents and before agent, file, and task options", () => {
    const options = inlineMentionSuggestions(items, tasks, "", undefined, personalAgents, undefined, [studio]);
    expect(options.map((option) => option.kind)).toEqual(["personal-agent", "computer-target", "agent", "file", "task"]);
    expect(options[1]).toEqual({ id: "computer:studio", kind: "computer-target", row: studio });
  });

  test("limits matching computers to four", () => {
    const computers = [studio, ...Array.from({ length: 4 }, (_, i) => computer(`studio-${i}`, "Studio Mac"))];
    expect(search(computers, "stdmc")).toHaveLength(4);
  });

  test("filters names fuzzily", () => {
    expect(search([studio, travel, build, scratch], "trvlmb").map(({ id }) => id)).toEqual(["computer:travel"]);
    expect(search([studio, travel, build, scratch], "zzzzz")).toEqual([]);
  });

  test("matches the multi-word query Build box and keeps the inactive result selectable", () => {
    expect(search([studio, build], "Build box")).toEqual([
      { id: "computer:build", kind: "computer-target", row: build },
    ]);
  });

  test("excludes disabled and selected rows before limiting", () => {
    const unavailable = computer("disabled", "Studio Mac", { disabled: true });
    const selected = computer("selected", "Travel MacBook", { selected: true });
    expect(search([unavailable, selected, studio, travel, build, scratch]).map(({ id }) => id)).toEqual([
      "computer:studio", "computer:travel", "computer:build", "computer:scratch",
    ]);
    expect(search([unavailable, selected], "mac")).toEqual([]);
  });

  test("does not offer Native shell through a computer mention", () => {
    const native = computer("native:studio", "Studio Mac", { native: true });
    expect(search([native, studio], "Studio Mac").map(({ id }) => id)).toEqual(["computer:studio"]);
  });

  test("preserves the supplied order for an empty query", () => {
    expect(search([travel, studio, scratch, build]).map(({ id }) => id)).toEqual([
      "computer:travel", "computer:studio", "computer:scratch", "computer:build",
    ]);
  });

  test("preserves the old call shape when computer rows are omitted", () => {
    const oldResult = inlineMentionSuggestions(items, tasks, "", undefined, personalAgents, undefined);
    expect(oldResult.map(({ kind }) => kind)).toEqual(["personal-agent", "agent", "file", "task"]);
    expect(inlineMentionSuggestions(items, tasks, "", undefined, personalAgents, undefined, [])).toEqual(oldResult);
  });
});

