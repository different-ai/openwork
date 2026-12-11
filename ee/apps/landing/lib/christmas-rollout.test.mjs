import assert from "node:assert/strict";
import test from "node:test";
import {
  formatChristmasApplicationSummary,
  validateChristmasApplication,
} from "./christmas-rollout.ts";

test("validateChristmasApplication accepts a complete application", () => {
  const result = validateChristmasApplication({
    fullName: "Jane Doe",
    workEmail: "Jane@Example.com",
    company: "Acme Corp",
    companySize: "201-1,000",
    role: "VP Engineering",
    hostingEnvironment: "AWS",
    christmasAccess: "Yes, point of contact available to pair on setup calls",
    leadershipBuyIn: "Yes, leadership approved",
    firstWorkflow: "Connect Jira and Bedrock for platform engineering",
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.data.workEmail, "jane@example.com");
    const summary = formatChristmasApplicationSummary(
      result.data,
      { utm_source: "resend", utm_campaign: "2026_12_christmas_self_host" },
      "2026-12-10T04:00:00.000Z",
    );
    assert.match(summary, /Company: Acme Corp/);
    assert.match(summary, /Company size: 201-1,000/);
    assert.match(summary, /utm_source=resend/);
  }
});

test("validateChristmasApplication rejects missing required fields and invalid enums", () => {
  const missingEmail = validateChristmasApplication({
    fullName: "Jane Doe",
    workEmail: "not-an-email",
    company: "Acme Corp",
    companySize: "50-200",
    role: "CTO",
    hostingEnvironment: "GCP",
    christmasAccess: "Yes, point of contact available with direct environment access",
    leadershipBuyIn: "Yes, leadership approved",
  });
  assert.equal(missingEmail.ok, false);

  const badSize = validateChristmasApplication({
    fullName: "Jane Doe",
    workEmail: "jane@example.com",
    company: "Acme Corp",
    companySize: "giant",
    role: "CTO",
    hostingEnvironment: "GCP",
    christmasAccess: "Yes, point of contact available with direct environment access",
    leadershipBuyIn: "Yes, leadership approved",
  });
  assert.equal(badSize.ok, false);
});
