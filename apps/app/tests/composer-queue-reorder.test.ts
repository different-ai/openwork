import { afterEach, beforeEach, expect, mock, test } from "bun:test";

import { getComposerQueuedDrafts, getNextComposerQueuedDraft, splitQueuedDraftsByPriority, useComposerStateStore } from "../src/react-app/domains/session/surface/composer-state-store";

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

test("prioritizes requested sends in request order and preserves owner / generation eligibility", () => {
  const [first, second, third] = order();
  const steer = { owner: "owner", generation: 1, agent: null };
  store.getState().requestQueuedDraftSend(sessionId, third.id, steer);
  store.getState().requestQueuedDraftSend(sessionId, second.id, steer);
  const { requested, pending } = splitQueuedDraftsByPriority(order());
  expect(requested.map((item) => item.id)).toEqual([third.id, second.id]);
  expect(pending).toEqual([first]);
  expect(getNextComposerQueuedDraft(store.getState(), sessionId, "owner", 1)?.id).toBe(third.id);
  expect(getNextComposerQueuedDraft(store.getState(), sessionId, "owner", 2)).toBe(first);
  expect(getNextComposerQueuedDraft(store.getState(), sessionId, "other", 1)).toBe(first);
});

test("reorders requested sends monotonically without making plain drafts jump priority", () => {
  const [first, second, third] = order();
  const steer = { owner: "owner", generation: 1, agent: "agent" };
  store.getState().requestQueuedDraftSend(sessionId, third.id, steer);
  store.getState().requestQueuedDraftSend(sessionId, second.id, steer);
  const priorRank = order().find((item) => item.id === second.id)?.steer?.order ?? 0;
  store.getState().reorderQueuedDrafts(sessionId, [second.id, first.id, third.id]);
  const [requestedFirst, requestedSecond, pending] = order();
  expect(order().map((item) => item.id)).toEqual([second.id, third.id, first.id]);
  expect(requestedFirst.steer).toEqual({ ...steer, order: priorRank + 1 });
  expect(requestedSecond.steer).toEqual({ ...steer, order: priorRank + 2 });
  expect(pending).toBe(first);
  expect(getNextComposerQueuedDraft(store.getState(), sessionId, "owner", 1)).toBe(requestedFirst);
  store.getState().requestQueuedDraftSend(sessionId, first.id, steer);
  expect(order()[2].steer?.order).toBe(priorRank + 3);
  expect(getNextComposerQueuedDraft(store.getState(), sessionId, "owner", 1)).toBe(requestedFirst);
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
