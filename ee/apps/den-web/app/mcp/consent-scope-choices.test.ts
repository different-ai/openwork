import assert from "node:assert/strict";
import { test } from "node:test";
import { consentScopeChoices, consentSelection, mcpPermissionLines, selectedConsentScope } from "./consent-scope-choices";
import { fetchPartialScopes } from "./use-consent-scope-selection";

test("only an explicit true profile response enables choices for the exact app", async (t) => {
  const clientId = "https://agent.example/app.json?part=1&revision=2";
  for (const [status, body, expected] of [[200, { partialScopes: true }, true], [200, { partialScopes: false }, false], [200, {}, false], [200, { partialScopes: "true" }, false], [503, { partialScopes: true }, false]] as const) {
    let request: URL | undefined;
    const fetch = t.mock.method(globalThis, "fetch", (path: string) => {
      request = new URL(path, "https://workspace.example");
      return Response.json(body, { status });
    });
    assert.equal(await fetchPartialScopes(clientId), expected);
    assert.equal(request?.pathname, "/v1/oauth/consent-profile");
    assert.deepEqual([...request.searchParams], [["client_id", clientId]]);
    fetch.mock.restore();
  }
  t.mock.method(globalThis, "fetch", () => { throw new Error("offline"); });
  assert.equal(await fetchPartialScopes(clientId), false);
});

test("legacy approvals keep the original wording, scope string and missing-scope default", () => {
  const requested = "email  mcp:read mcp:read";
  const legacy = consentSelection(requested, false, ["mcp:read"]);
  assert.equal(legacy.approved, requested);
  assert.deepEqual(legacy.choices, []);
  assert.equal(consentSelection(null, false, []).approved, "openid profile email mcp:read");
  assert.equal(consentSelection(null, true, []).empty, true);
});

test("turning off the displayed identity choice excludes only the requested identity permissions", () => {
  const scope = "mcp:read email mcp:write openid";
  assert.equal(consentSelection(scope, true, ["email"]).approved, "mcp:read mcp:write");
  assert.equal(consentSelection(scope, true, ["mcp:write", "mcp:read", "email"]).empty, true);
});

test("an unfamiliar permission is a separate choice rather than an invisible approval", () => {
  const scope = "mcp:read mcp:read example:read";
  assert.deepEqual(consentScopeChoices(scope)[1], { label: "Permission 3 in Technical details", scopes: ["example:read"] });
  assert.equal(consentSelection(scope, true, ["example:read"]).approved, "mcp:read");
  assert.deepEqual(mcpPermissionLines(scope), ["Find and read what is in this workspace"]);
});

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
