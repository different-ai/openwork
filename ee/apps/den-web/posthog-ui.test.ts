import assert from "node:assert/strict";
import test from "node:test";
import { posthogPersonUrl, posthogUiHost } from "./posthog-ui";

test("the PostHog site follows the region analytics is sent to", () => {
  assert.equal(posthogUiHost("https://us.i.posthog.com"), "https://us.posthog.com");
  assert.equal(posthogUiHost("https://eu.i.posthog.com"), "https://eu.posthog.com");
  assert.equal(posthogUiHost(undefined), "https://us.posthog.com");
  assert.equal(posthogUiHost(""), "https://us.posthog.com");
});

test("a person link names the project and uses the user id as the PostHog id", () => {
  assert.equal(posthogPersonUrl("user_dana_1", "phc_test", "https://us.i.posthog.com"), "https://us.posthog.com/project/phc_test/person/user_dana_1");
  assert.equal(posthogPersonUrl("user_dana_1", "phc_test", "https://eu.i.posthog.com"), "https://eu.posthog.com/project/phc_test/person/user_dana_1");
  assert.equal(posthogPersonUrl("user_dana_1", " phc_test ", undefined), "https://us.posthog.com/project/phc_test/person/user_dana_1");
  assert.equal(posthogPersonUrl("id/with space?x=1", "phc_test", undefined), "https://us.posthog.com/project/phc_test/person/id%2Fwith%20space%3Fx%3D1");
});

test("there is no person link when PostHog is not set up", () => {
  for (const projectKey of [undefined, "", "   "]) {
    assert.equal(posthogPersonUrl("user_dana_1", projectKey, "https://us.i.posthog.com"), null);
  }
  assert.equal(posthogPersonUrl("", "phc_test", "https://us.i.posthog.com"), null);
});
