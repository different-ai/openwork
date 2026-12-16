import assert from "node:assert/strict";
import { test } from "node:test";
import { installDashboardHost, type DashboardHost } from "../../_lib/dashboard-host";
import { billingInvitation, clearBillingInvitation, saveBillingInvitation, watchBillingReturn } from "./billing-recovery";

function visit(scopeKey: string): DashboardHost {
  return {
    scopeKey,
    organizationId: "current",
    location: () => new URL("https://dashboard.example.test/dashboard/billing"),
    navigate: () => assert.fail("resuming a draft must not navigate"),
    request: async () => assert.fail("resuming a draft must not send an invitation"),
  };
}

test("an invitation round trip preserves the selected team and role for this visit only", () => {
  const draft = { email: "member@example.test", role: "reviewer", teamId: "operations" };
  const close = installDashboardHost(visit("first"));
  saveBillingInvitation(draft);
  assert.deepEqual(billingInvitation(), draft);
  clearBillingInvitation();
  assert.equal(billingInvitation(), null);
  saveBillingInvitation(draft);
  close();
  const leave = installDashboardHost(visit("next"));
  assert.equal(billingInvitation(), null);
  leave();
});

test("a verified plan upgrade can renew the data scope without losing the invitation", () => {
  const invitationVisit = {};
  const before = installDashboardHost({ ...visit("free"), invitationVisit });
  const draft = { email: "member@example.test", role: "member", teamId: "support" };
  saveBillingInvitation(draft);
  before();
  const after = installDashboardHost({ ...visit("paid"), invitationVisit });
  assert.deepEqual(billingInvitation(), draft);
  after();
  const unrelated = installDashboardHost({ ...visit("paid"), invitationVisit: {} });
  assert.equal(billingInvitation(), null);
  unrelated();
});

test("only one focus inside the initiating visit checks the payment status", () => {
  const events = new EventTarget();
  let checks = 0;
  const close = installDashboardHost(visit("paying"));
  const refresh = () => { checks += 1; };
  const focus = () => events.dispatchEvent(new Event("focus"));
  watchBillingReturn(events, refresh);
  focus();
  focus();
  assert.equal(checks, 1);
  watchBillingReturn(events, refresh).abort();
  focus();
  assert.equal(checks, 1);
  watchBillingReturn(events, refresh);
  close();
  const leave = installDashboardHost(visit("rotated"));
  focus();
  assert.equal(checks, 1);
  leave();
});
