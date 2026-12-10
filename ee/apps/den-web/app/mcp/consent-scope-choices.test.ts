import assert from "node:assert/strict";
import { test } from "node:test";
import { consentScopeChoices, mcpPermissionLines, selectedConsentScope } from "./consent-scope-choices";

test("all supported permissions start selected, with identity as one choice", () => {
  const requested = "email mcp:write openid offline_access mcp:read profile";
  const choices = consentScopeChoices(requested);
  assert.deepEqual(choices.map((choice) => choice.scopes), [
    ["email", "openid", "profile"], ["mcp:read"], ["mcp:write"], ["offline_access"],
  ]);
  assert.deepEqual(mcpPermissionLines(requested), [
    "See your name and email", "Find and read what is in this workspace",
    "Use your connected tools, including actions that create, change, or delete data", "Stay connected until you remove it",
  ]);
  assert.equal(selectedConsentScope(requested, choices.flatMap((choice) => choice.scopes)), requested);
});

test("a subset stays in request order, without adding the rest of the identity group", () => {
  const requested = "mcp:write email mcp:read";
  assert.deepEqual(consentScopeChoices(requested)[0].scopes, ["email"]);
  assert.equal(selectedConsentScope(requested, ["email", "mcp:write", "profile", "openid", "offline_access"]), "mcp:write email");
});

test("clearing all choices or receiving no permissions produces no approval scope", () => {
  assert.equal(selectedConsentScope("openid mcp:read", []), "");
  assert.equal(selectedConsentScope("", ["mcp:read"]), "");
  assert.deepEqual(consentScopeChoices("  "), []);
});

test("extra whitespace and duplicates do not create additional choices or permissions", () => {
  const requested = " mcp:read\topenid mcp:read\nemail  ";
  const choices = consentScopeChoices(requested);
  assert.equal(choices.length, 2);
  assert.equal(selectedConsentScope(requested, choices[1].scopes), "mcp:read");
});
