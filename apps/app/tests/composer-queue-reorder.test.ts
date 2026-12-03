import { afterEach, beforeEach, expect, mock, test } from "bun:test";

import { getComposerQueuedDrafts, useComposerStateStore } from "../src/react-app/domains/session/surface/composer-state-store";

const sessionId = "queue-reorder-test";
const store = useComposerStateStore;
const order = () => getComposerQueuedDrafts(store.getState(), sessionId);

beforeEach(() => {
  for (const text of ["First", "Second", "Third"]) {
    store.getState().appendQueuedDraft(sessionId, { text, mode: "prompt", parts: [], attachments: [] });
  }
});

afterEach(() => store.getState().clearQueuedDrafts(sessionId));

test("reorders queued drafts without replacing the items", () => {
  const [first, second, third] = order();
  store.getState().reorderQueuedDrafts(sessionId, [third.id, first.id, second.id]);
  expect(order()).toEqual([third, first, second]);
  expect(order()[0]).toBe(third);
});

test.each([
  ["same order", (ids: string[]) => ids],
  ["duplicate IDs", ([first, second]: string[]) => [first, second, first]],
  ["length mismatch", ([first]: string[]) => [first]],
  ["unknown ID", ([first, second]: string[]) => [first, second, "unknown"]],
] as const)("does not update or notify for %s", (_name, makeInput) => {
  const previous = store.getState();
  const listener = mock(() => {});
  const unsubscribe = store.subscribe(listener);
  try {
    previous.reorderQueuedDrafts(sessionId, makeInput(order().map((item) => item.id)));
    expect(store.getState()).toBe(previous);
    expect(listener).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
  }
});
