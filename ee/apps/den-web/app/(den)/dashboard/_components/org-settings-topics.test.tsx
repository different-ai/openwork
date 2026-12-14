import assert from "node:assert/strict";
import { test } from "node:test";
import { settingsTopics } from "./org-settings-topics";

test("organization settings opens with only the identity and membership topic selected", () => {
  const { active, tabs } = settingsTopics("", true, true);
  assert.equal(active, "organization");
  assert.deepEqual(tabs.map((tab) => tab.value), ["organization", "models", "automations", "computers", "advanced"]);
});

test("existing links select the right topic", () => {
  for (const [hash, topic] of Object.entries({ identity: "organization", domains: "organization", models: "models", automations: "automations", computers: "computers", desktop: "computers", sandboxes: "computers", owner: "advanced", "web-origins": "advanced" })) {
    assert.equal(settingsTopics(`#${hash}`, true, true).active, topic);
  }
});

test("hidden and unknown topics fall back to organization details", () => {
  for (const hash of ["#owner", "#web-origins", "#models", "#advanced", "#nothing"]) {
    const { active, tabs } = settingsTopics(hash, false, false);
    assert.equal(active, "organization");
    assert.deepEqual(tabs.map((tab) => tab.value), ["organization", "automations", "computers"]);
  }
});
