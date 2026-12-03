import assert from "node:assert/strict";
import test from "node:test";
import { linearIssueUrlSchema } from "./linear-issue-url";

test("accepts Linear issue links and missing links", () => {
  assert.equal(linearIssueUrlSchema.safeParse("https://linear.app/example/issue/ENG-1/title").success, true);
  assert.equal(linearIssueUrlSchema.safeParse(null).success, true);
  assert.equal(linearIssueUrlSchema.safeParse(undefined).success, true);
});

test("rejects links that are not http or https", () => {
  assert.equal(linearIssueUrlSchema.safeParse("javascript:alert(1)").success, false);
  assert.equal(linearIssueUrlSchema.safeParse("ftp://linear.app/issue").success, false);
});
