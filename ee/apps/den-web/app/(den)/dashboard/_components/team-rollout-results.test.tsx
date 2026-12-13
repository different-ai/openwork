import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TeamRolloutResults } from "./team-rollout-results";

test("results lead with exceptions, count each status, and never promise runtime readiness", () => {
  const html = renderToStaticMarkup(<TeamRolloutResults teamName="Pilot" providers={[]} rows={[
    { memberId: "internal-1", name: "Assigned person", status: "assigned", reason: "Through Pilot" },
    { memberId: "internal-2", name: "Check membership", status: "unknown", reason: "Confirm membership." },
    { memberId: "internal-3", name: "Still invited", status: "invited", reason: "Check invitation." },
    { memberId: "internal-4", name: "Missing grant", status: "unassigned", reason: "Review assignments." },
  ]} />);
  assert.match(html, /Missing grant.*Check membership.*Still invited.*Assigned person/);
  assert.equal(html.match(/<dd[^>]*>1<\/dd>/g)?.length, 4);
  assert.match(html, /Does not verify sign-in or workflows/);
  assert.doesNotMatch(html, /internal-|ready to use|can run/i);
});

test("empty teams have guidance, not a misleading success count", () => {
  const html = renderToStaticMarkup(<TeamRolloutResults teamName="Pilot" providers={[]} rows={[]} />);
  assert.match(html, /Add or invite a member/);
  assert.doesNotMatch(html, /<dd|Member results|ready/i);
});
