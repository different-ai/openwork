import assert from "node:assert/strict";
import test from "node:test";
import { linkedWorkbotOrganization, workbotAuthReturnTo, workbotSignInRoute } from "./workbot-team-link";

const org = "org_" + "1".repeat(26);
const other = "org_" + "2".repeat(26);
const directory = [{ id: other }, { id: org }];
const origin = "https://den.example.test";
const drive = "/dashboard/drive?org=" + org;
const request = drive + "&request=73a091ef-5573-4f38-8fd0-5639159bf6f8";

test("Drive links preserve the selected organization and review request through sign-in", () => {
  for (const path of [drive, request]) {
    const signIn = new URL(workbotSignInRoute(origin + path), origin);
    assert.equal(workbotAuthReturnTo(signIn.searchParams.get("workbotReturnTo")), path);
    assert.equal(linkedWorkbotOrganization(origin + path, directory), org);
  }
  assert.equal(linkedWorkbotOrganization(origin + "/dashboard/drive", directory), null);
});

test("Drive links reject the wrong team, ambiguous identifiers and unexpected redirects", () => {
  assert.throws(() => linkedWorkbotOrganization(origin + request, [{ id: other }]), /unavailable/);
  for (const path of [drive + "&org=" + other, drive + "&request=bad", request + "&request=bad",
    drive + "&next=https://example.org", drive + "&workbotOrganizationId=" + other, drive + "#fragment"]) {
    assert.equal(workbotAuthReturnTo(path), null);
    assert.throws(() => linkedWorkbotOrganization(origin + path, directory), /unavailable/);
  }
});

test("Workbot recovery links keep their original paths and parameters", () => {
  const settings = "/dashboard/workbot-settings?workbotOrganizationId=" + org;
  assert.equal(workbotAuthReturnTo(settings), settings);
  assert.equal(linkedWorkbotOrganization(origin + settings, directory), org);
  assert.equal(workbotAuthReturnTo(settings + "&request=bad"), null);
});
