import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { forgetBilling, readBillingSummary, readInvoicePage } from "./billing-reads";
import { installDashboardHost, type DashboardHost } from "../../_lib/dashboard-host";
import { confirmedPlanReturn, rememberPlanReturn, billingInvitation, billingProviderAddress, billingReturnPath, clearBillingInvitation, saveBillingInvitation, watchBillingReturn } from "./billing-recovery";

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

test("billing shares equivalent mounts within one scope and refreshes after an action", async () => {
  const client = new QueryClient();
  let calls = 0;
  const load = async () => ({ people: ++calls });
  const read = () => readBillingSummary(client, "mount", load);
  const close = installDashboardHost(visit("one"));
  assert.deepEqual(await Promise.all([read(), read()]), [{ people: 1 }, { people: 1 }]);
  assert.deepEqual(await read(), { people: 1 });
  assert.deepEqual(await readBillingSummary(client, "refresh", load), { people: 2 });
  forgetBilling(client);
  assert.deepEqual(await read(), { people: 3 });
  close();
  const leave = installDashboardHost(visit("another"));
  assert.deepEqual(await read(), { people: 4 });
  leave();
  client.clear();
});

test("invoices share a single pending request without storing provider links", async () => {
  const client = new QueryClient();
  const close = installDashboardHost(visit("invoices"));
  let calls = 0;
  const load = async () => ({ invoices: [], nextCursor: String(++calls) });
  const first = readInvoicePage(client, null, load);
  assert.equal(readInvoicePage(client, null, load), first);
  const next = readInvoicePage(client, "next", load);
  assert.notEqual(next, first);
  const other = readInvoicePage(new QueryClient(), null, load);
  assert.notEqual(other, first);
  await Promise.all([first, next, other]);
  await readInvoicePage(client, null, load);
  assert.equal(calls, 4);
  assert.equal(client.getQueryCache().getAll().length, 0);
  await assert.rejects(readInvoicePage(client, null, async () => { throw new Error("Unavailable"); }));
  await readInvoicePage(client, null, load);
  assert.equal(calls, 5);
  close();
});

test("hosted billing links stay with the provider and local checkout stays local", () => {
  const close = installDashboardHost(visit("billing"));
  const portal = "https://billing.stripe.com/session";
  assert.equal(billingProviderAddress(portal), portal);
  const local = "http://127.0.0.1:4321/checkout";
  for (const invalid of [null, "bad", "https://stripe.com.example.org", "http://billing.stripe.com", "https://example.org@stripe.com", local]) {
    assert.equal(billingProviderAddress(invalid), null);
  }
  close();
  const leave = installDashboardHost({ ...visit("local"), location: () => new URL("http://localhost:8080/dashboard/billing") });
  assert.equal(billingProviderAddress(local), local);
  leave();
});

test("the desktop checkout return comes from the current host only", () => {
  const close = installDashboardHost(visit("web"));
  assert.equal(billingReturnPath("/dashboard/members"), "/dashboard/members");
  assert.equal(billingReturnPath("desktop"), "/dashboard/billing");
  assert.equal(billingReturnPath("https://example.org"), "/dashboard/billing");
  close();
  const leave = installDashboardHost({ ...visit("desktop"), desktop: true });
  assert.equal(billingReturnPath("/dashboard/members"), "desktop");
  leave();
});

test("only a confirmed plan checkout offers the originating settings page in the same visit", () => {
  const invitationVisit = {};
  const target = "/dashboard/org-settings";
  const location = () => new URL("https://dashboard.example.test/dashboard/billing?plan=team&returnTo=%2Fdashboard%2Forg-settings");
  const host = { ...visit("before"), invitationVisit, location };
  const activePlan: { tier: "team"; source: "stripe" } = { tier: "team", source: "stripe" };
  const confirmed = () => confirmedPlanReturn(activePlan, true);
  const before = installDashboardHost(host);
  assert.equal(confirmed(), null);
  rememberPlanReturn(null, "free", target);
  assert.equal(confirmed(), null);
  rememberPlanReturn("team", "team", target);
  assert.equal(confirmed(), null);
  rememberPlanReturn("team", "free", "https://example.test");
  assert.equal(confirmed(), null);
  rememberPlanReturn("team", "free", target);
  assert.equal(confirmedPlanReturn(null, true), null);
  assert.equal(confirmedPlanReturn(activePlan, false), null);
  assert.equal(confirmedPlanReturn({ tier: "free", source: "default" }, false), null);
  assert.equal(confirmedPlanReturn({ tier: "enterprise", source: "stripe" }, true), null);
  assert.equal(confirmedPlanReturn({ tier: "team", source: "manual" }, true), null);
  before();
  const rotated = installDashboardHost({ ...host, scopeKey: "after" });
  assert.equal(confirmed(), target);
  rotated();
  for (const change of [
    { invitationVisit: {} },
    { organizationId: "another" },
    { location: () => new URL(location().href + "&checkout=canceled") },
    { location: () => new URL(location().href + "&addPeople=1") },
    { location: () => new URL("https://dashboard.example.test/dashboard/billing") },
  ]) {
    const leave = installDashboardHost({ ...host, ...change });
    assert.equal(confirmed(), null);
    leave();
  }
  const finish = installDashboardHost(host);
  saveBillingInvitation({ email: "member@example.test", role: "member", teamId: "team" });
  assert.equal(confirmed(), null);
  clearBillingInvitation();
  rememberPlanReturn(null, "team", target);
  assert.equal(confirmed(), null);
  finish();
});

test("early focus cannot consume a pending checkout or release a second purchase", async () => {
  const { beginPayment, pendingPayment, reconcilePayment } = await import("./billing-recovery");
  const close = installDashboardHost(visit("purchase"));
  try {
    beginPayment("team");
    assert.equal(reconcilePayment({ tier: "free", source: "default" }, false), false);
    assert.equal(pendingPayment(), "team");
    assert.equal(reconcilePayment({ tier: "team", source: "stripe" }, false), false);
    assert.equal(reconcilePayment({ tier: "team", source: "stripe" }, true), true);
    assert.equal(pendingPayment(), null);
    beginPayment("seats");
    assert.equal(reconcilePayment(null, false), false);
    assert.equal(reconcilePayment(null, true), true);
    beginPayment("team");
    assert.equal(reconcilePayment({ tier: "free", source: "default" }, false, true), true);
    assert.equal(pendingPayment(), null);
  } finally {
    close();
  }
});
