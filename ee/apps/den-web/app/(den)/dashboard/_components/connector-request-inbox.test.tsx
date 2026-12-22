import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ConnectorRequestRow } from "./connector-request-inbox";

const item = { id: "one", name: "Microsoft 365", presetId: "microsoft-365", requesterMemberId: "member", requesterName: "Team member", createdAt: "2026-01-01T00:00:00.000Z", status: "pending" as const };
const props = { item, href: "/dashboard/mcp-connections/new/microsoft-365", existing: false, shared: false, saving: false, decide: () => {} };

test("a decision names the requester and app, with no implication of automatic sharing", () => {
  const html = renderToStaticMarkup(<ConnectorRequestRow {...props} />);
  assert.match(html, /Team member requested access/);
  assert.match(html, /Microsoft 365/);
  assert.match(html, /Approve setup/);
  assert.match(html, /Decline/);
  assert.doesNotMatch(html, /Grant access|Everyone/);
});

test("an approved request stays actionable until setup or sharing is complete", () => {
  const approved = { ...item, status: "approved" as const };
  const unconfigured = renderToStaticMarkup(<ConnectorRequestRow {...props} item={approved} />);
  assert.match(unconfigured, /Approved, setup needed/);
  assert.match(unconfigured, /\/new\/microsoft-365/);
  const configured = renderToStaticMarkup(<ConnectorRequestRow {...props} item={approved} existing href="/dashboard/mcp-connections/existing" />);
  assert.match(configured, /Manage access/);
  assert.match(configured, /mcp-connections\/existing/);
  assert.doesNotMatch(configured, /Decline/);
});
