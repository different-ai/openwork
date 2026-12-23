import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { changePlan, previewPlanChange, requestedPlanFromSearch, upgradeHref, type BillingPlans, type BillingPlanSummary } from "../../_lib/billing-checkout";
import { BillingInvoiceRow } from "./billing-invoice-row";
import { BillingPlanCard } from "./billing-plan-card";
import { planSwitchDueLabel } from "./billing-plan-switch-dialog";
import { enterpriseUpgradeLabel } from "./enterprise-plan-notice";

const noop = () => undefined;
const offer = (unitAmount: number, available = true) => ({ available, unitAmount, currency: "usd", interval: "month" });
const bothSold: BillingPlans = { team: offer(1000), enterprise: offer(2500) };

function summary(overrides: Partial<BillingPlanSummary> = {}): BillingPlanSummary {
  return { tier: "free", source: "default", people: 4, joined: 3, invited: 1, freeSeatCount: 5, userLimit: null, endsAt: null, ...overrides };
}

function card(plan: BillingPlanSummary, plans: BillingPlans = bothSold, seatQuantity: number | null = null) {
  return renderToStaticMarkup(
    <BillingPlanCard
      plan={plan}
      plans={plans}
      seatQuantity={seatQuantity}
      seatInterval="month"
      canManageBilling
      canOpenPortal
      requestedAddPeople={0}
      requestedPlan={null}
      busy={null}
      checkoutPlan={null}
      notSold={[]}
      onStartPlan={noop}
      onSwitchPlan={noop}
      onOpenPortal={noop}
    />,
  );
}

test("a Free workspace is offered Team and Enterprise with totals for its people", () => {
  const html = card(summary());
  assert.match(html, /data-testid="billing-plan-quote-team"[^>]*>4 people × \$10\.00 = \$40\.00 per month/);
  assert.match(html, /data-testid="billing-plan-quote-enterprise"[^>]*>4 people × \$25\.00 = \$100\.00 per month/);
  assert.match(html, /Start Enterprise/);
});

test("without a card price, Enterprise stays a contract you talk to us about", () => {
  const html = card(summary(), { team: offer(1000), enterprise: offer(2500, false) });
  assert.doesNotMatch(html, /Start Enterprise/);
  assert.match(html, /data-testid="billing-plan-offer-contract"/);
  assert.match(html, /Talk to us/);
});

test("a Team workspace paying by card can switch to Enterprise at the new total", () => {
  const html = card(summary({ tier: "team", source: "stripe" }), bothSold, 6);
  assert.match(html, /6 people × \$10\.00/);
  assert.match(html, /Enterprise is \$25\.00 per person per month: \$150\.00 for 6 people\./);
  assert.match(html, /data-testid="billing-plan-switch-enterprise"/);
});

test("Enterprise paid by card is billed at $25 and can switch back to Team", () => {
  const html = card(summary({ tier: "enterprise", source: "stripe" }), bothSold, 6);
  assert.match(html, /6 people × \$25\.00/);
  assert.match(html, /data-testid="billing-plan-switch-team"/);
});

test("a paused agreement directs the member to billing instead of selling another subscription", () => {
  const html = card(summary({ tier: "free", source: "stripe", contracted: true }));
  assert.match(html, /Enterprise access paused/);
  assert.doesNotMatch(html, /billing-plan-offers|Switch to Team/);
});

test("an adopted Enterprise agreement shows no self-serve price or switch", () => {
  const html = card(summary({ tier: "enterprise", source: "stripe", contracted: true }), bothSold, 4);
  assert.match(html, /Billed under your contract/);
  assert.doesNotMatch(html, /\$100|\$25|Switch to Team/);
});

test("a zero-seat subscription never offers a $0 switch", () => {
  const html = card(summary({ tier: "team", source: "stripe" }), bothSold, 0);
  assert.doesNotMatch(html, /billing-plan-switch/);
});

test("a contract Enterprise plan offers no card switch", () => {
  const html = card(summary({ tier: "enterprise", source: "manual", userLimit: 20 }));
  assert.doesNotMatch(html, /billing-plan-switch/);
  assert.doesNotMatch(html, /Manage plan/);
});

test("upgrade links carry the plan and a dashboard path to come back to", () => {
  assert.equal(upgradeHref({ billingHref: "/dashboard/billing", plan: "enterprise", returnTo: "/dashboard/scim" }), "/dashboard/billing?plan=enterprise&returnTo=%2Fdashboard%2Fscim");
  assert.equal(upgradeHref({ billingHref: "/dashboard/billing", plan: "enterprise", returnTo: "https://example.com" }), "/dashboard/billing?plan=enterprise");
  assert.equal(requestedPlanFromSearch("?plan=enterprise"), "enterprise");
  assert.equal(requestedPlanFromSearch("?plan=free"), null);
  assert.equal(enterpriseUpgradeLabel(), "Upgrade to Enterprise · $25.00 per person per month");
});

test("the switch dialog says what is charged or credited now", () => {
  const preview = { from: "team", plan: "enterprise", people: 6, unitAmount: 2500, monthlyTotal: 15000, previousMonthlyTotal: 6000, prorationDate: 1800000000, creditAmount: 0, amountDueNow: 4500, currency: "usd", interval: "month", nextChargeAt: null } as const;
  assert.equal(planSwitchDueLabel(preview), "$45.00 is due now after applying your account balance.");
  assert.equal(planSwitchDueLabel({ ...preview, amountDueNow: 0, creditAmount: 4500 }), "$45.00 will be added to your account credit.");
  assert.equal(planSwitchDueLabel({ ...preview, amountDueNow: 0 }), "Nothing is charged now.");
});

test("plan switch calls preview with GET and switch with POST", async () => {
  const calls: { path: string; method: string | undefined; body: unknown }[] = [];
  const reply = (payload: unknown) => async (path: string, init: RequestInit) => {
    calls.push({ path, method: init.method, body: init.body });
    return { response: new Response(null, { status: 200 }), payload };
  };
  const preview = await previewPlanChange("enterprise", reply({ from: "team", plan: "enterprise", people: 2, unitAmount: 2500, monthlyTotal: 5000, previousMonthlyTotal: 2000, prorationDate: 1800000000, creditAmount: 0, amountDueNow: 1500, currency: "usd", interval: "month", nextChargeAt: null }));
  assert.equal(preview.amountDueNow, 1500);
  const result = await changePlan(preview, reply({ plan: "enterprise", pendingPayment: false }));
  assert.equal(result.plan, "enterprise");
  assert.deepEqual(calls, [
    { path: "/v1/billing/plan/change?plan=enterprise", method: "GET", body: undefined },
    { path: "/v1/billing/plan/change", method: "POST", body: JSON.stringify({ plan: "enterprise", prorationDate: 1800000000, people: 2, amountDueNow: 1500, creditAmount: 0 }) },
  ]);
});

test("offers display the current server price for the selected number of people", () => {
  const html = card(summary(), { team: offer(1200), enterprise: offer(3000) });
  assert.match(html, /4 people × \$12\.00 = \$48\.00 per month/);
  assert.match(html, /4 people × \$30\.00 = \$120\.00 per month/);
});

test("an invoice can provide independent hosted and PDF actions", () => {
  const row = { date: "6 Nov", number: "Test", amount: "$60", status: "paid" } as const;
  const links = { href: "https://invoice.stripe.com/view", pdfHref: "https://invoice.stripe.com/pdf" };
  const html = renderToStaticMarkup(<BillingInvoiceRow {...row} {...links} />);
  assert.match(html, /href="https:\/\/invoice\.stripe\.com\/view"/);
  assert.match(html, /href="https:\/\/invoice\.stripe\.com\/pdf"/);
  assert.doesNotMatch(renderToStaticMarkup(<BillingInvoiceRow {...row} />), /href=/);
});
