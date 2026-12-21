import assert from "node:assert/strict";
import test from "node:test";
import type { CaptureResult } from "posthog-js";
import { beforeSendPosthog } from "./posthog-privacy";

const visitorId = "0197a3f2-6c1e-7b4d-9a52-3f8e1c2d4b6a";
const signUpUrl = `https://app.openworklabs.com/?mode=sign-up&utm_source=linkedin&ow_vid=${visitorId}#top`;

function event(name: string, properties: CaptureResult["properties"], extra: Partial<CaptureResult> = {}): CaptureResult {
  return { uuid: "0197a3f2-0000-7000-8000-000000000001", event: name, properties, ...extra };
}

test("the merge event keeps the two ids PostHog needs and nothing personal", () => {
  const sent = beforeSendPosthog(event("$create_alias", {
    alias: visitorId, distinct_id: "user_dana_1", token: "phc_test", $current_url: signUpUrl, email: "dana@acme.test", name: "Dana",
  }));
  assert.ok(sent);
  assert.equal(sent.event, "$create_alias");
  assert.equal(sent.properties.alias, visitorId);
  assert.equal(sent.properties.distinct_id, "user_dana_1");
  assert.equal(sent.properties.token, "phc_test");
  assert.equal("email" in sent.properties, false);
  assert.equal("name" in sent.properties, false);
  assert.equal(sent.properties.$current_url, "https://app.openworklabs.com/");
});

test("the website visitor id on the link never reaches a URL property", () => {
  const urls = Object.fromEntries([
    "$current_url", "$initial_current_url", "$referrer", "$initial_referrer",
    "$session_entry_url", "$session_exit_url", "$session_entry_referrer",
  ].map((key) => [key, signUpUrl]));
  const sent = beforeSendPosthog(event("$pageview", { ...urls, $set: { ...urls }, $set_once: { ...urls } }, { $set: { ...urls }, $set_once: { ...urls } }));
  assert.ok(sent);
  const serialized = JSON.stringify(sent);
  assert.equal(serialized.includes("ow_vid"), false);
  assert.equal(serialized.includes(visitorId), false);
  assert.equal(sent.properties.$current_url, "https://app.openworklabs.com/");
});

test("email and name are still removed from identify", () => {
  const sent = beforeSendPosthog(event("$identify", {
    distinct_id: "user_dana_1", $anon_distinct_id: "anon-web-app-id", $set: { email: "dana@acme.test", name: "Dana", plan: "team" },
  }, { $set: { email: "dana@acme.test", name: "Dana", plan: "team" } }));
  assert.ok(sent);
  assert.deepEqual(sent.properties.$set, { plan: "team" });
  assert.deepEqual(sent.$set, { plan: "team" });
  assert.equal(JSON.stringify(sent).includes("dana@acme.test"), false);
});
