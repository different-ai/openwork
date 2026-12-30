import assert from "node:assert/strict";
import test from "node:test";
import { getAuthResumeUrl, signsInInPlace } from "./auth-resume";
import { getMcpOAuthSelectOrganizationRoute } from "./mcp-oauth-route";

const origin = "https://den.example.test";
const search = `?id=cob_${"0".repeat(26)}&org=org_${"1".repeat(26)}`;

test("artifact links sign in in place and keep their query on callback", () => {
  for (const pathname of ["/artifact", "/artifact/"]) {
    assert.equal(signsInInPlace(pathname), true);
    assert.equal(getAuthResumeUrl({ pathname, search }, origin), `${origin}/artifact${search}`);
  }
});

test("tool approval links preserve the workspace and request through sign-in", () => {
  const pathname = "/tool-approvals";
  const approvalSearch = `?org=org_${"1".repeat(26)}&id=${"2".repeat(26)}`;
  assert.equal(signsInInPlace(pathname), true);
  assert.equal(getAuthResumeUrl({ pathname, search: approvalSearch }, origin), `${origin}${pathname}${approvalSearch}`);
  assert.equal(signsInInPlace(`${pathname}/nested`), false);
});

test("a guest returns to the exact shared collection after signing in", () => {
  const pathname = "/shared-workspace";
  const search = "?id=e6b3c455-e4d8-4173-aec0-6e3a495bb6e7";
  assert.equal(getAuthResumeUrl({ pathname, search }, origin), origin + pathname + search);
  assert.equal(signsInInPlace(pathname + "/settings"), false);
});

test("guest app sign-in returns only to the app invitation", () => {
  const pathname = "/shared-app";
  const search = "?id=e6b3c455-e4d8-4173-aec0-6e3a495bb6e7";
  assert.equal(getAuthResumeUrl({ pathname, search }, origin), origin + pathname + search);
  assert.equal(signsInInPlace(pathname + "/settings"), false);
});

test("only the exact artifact route signs in in place", () => {
  for (const pathname of ["/artifacts", "/artifact/nested", "/dashboard"]) {
    assert.equal(signsInInPlace(pathname), false);
    assert.equal(getAuthResumeUrl({ pathname, search }, origin), null);
  }
});

test("Library-only OAuth sign-in keeps the request query for consent and social sign-in", () => {
  const query = "response_type=code&client_id=example&scope=library%3Aread+offline_access&state=example";
  assert.equal(getMcpOAuthSelectOrganizationRoute(`?${query}`), `/mcp/select-organization?${query}`);
  assert.equal(getAuthResumeUrl({ pathname: "/", search: `?${query}` }, origin), `${origin}/?${query}`);
});

test("existing in-place links still resume on the same path", () => {
  for (const pathname of ["/connect/mcp", "/device", "/claim", "/join-sandbox"]) {
    assert.equal(getAuthResumeUrl({ pathname, search: "?value=example" }, origin), `${origin}${pathname}?value=example`);
  }
});
