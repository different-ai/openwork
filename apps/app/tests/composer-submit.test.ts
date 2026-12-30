import { expect, test } from "bun:test";

import { resolveComposerSubmit } from "../src/react-app/domains/session/surface/composer/composer-submit";

const working = {
  hasContent: true,
  disabled: false,
  busy: true,
  editing: false,
  stopping: false,
  submissionPreparing: false,
  modifier: false,
};

test("while the agent works, Enter follows the follow-up setting and the modifier does the other", () => {
  expect(resolveComposerSubmit(working)).toBe("queue");
  expect(resolveComposerSubmit({ ...working, modifier: true })).toBe("steer");
  expect(resolveComposerSubmit({ ...working, followUpDefault: "steer" })).toBe("steer");
  expect(resolveComposerSubmit({ ...working, followUpDefault: "steer", modifier: true })).toBe("queue");
});

test("a reply typed while the agent waits on its question is sent right away instead of held until the run ends", () => {
  expect(resolveComposerSubmit({ ...working, answeringQuestion: true })).toBe("steer");
  expect(resolveComposerSubmit({ ...working, answeringQuestion: true, modifier: true })).toBe("steer");
  expect(resolveComposerSubmit({ ...working, answeringQuestion: true, followUpDefault: "steer", modifier: true })).toBe("steer");
});

test("an open question does not change sending when the agent is idle or a message is being edited", () => {
  expect(resolveComposerSubmit({ ...working, busy: false, answeringQuestion: true })).toBe("send");
  expect(resolveComposerSubmit({ ...working, editing: true, answeringQuestion: true })).toBe("send");
  expect(resolveComposerSubmit({ ...working, hasContent: false, answeringQuestion: true })).toBeNull();
});

test("both shortcuts queue during persistent work instead of implying live steering", () => {
  for (const modifier of [true, false]) {
    expect(resolveComposerSubmit({ ...working, persistentActive: true, modifier, followUpDefault: "steer" })).toBe("queue");
    expect(resolveComposerSubmit({ ...working, persistentActive: true, modifier, followUpDefault: "queue" })).toBe("queue");
  }
});
