import assert from "node:assert/strict";
import { after, test } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { GatewayTrueFoundryOpenWorkLimits, GatewayTrueFoundryStatus, TrueFoundryBudgetPresence } from "@openwork/types/den/gateway";
import type { BudgetAuthority } from "@openwork/types/den/inference";
import { act } from "react";

GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
after(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  GlobalRegistrator.unregister();
});

const namedLimits: GatewayTrueFoundryOpenWorkLimits = { provider: true, organization: true, totalCount: 5, policies: [
  { name: "TrueFoundry monthly cap", scope: "provider" },
  { name: "Org daily limit", scope: "organization" },
  { name: "Weekly spend", scope: "organization" },
  { name: "Additional limit", scope: "organization" },
] };

async function mountedBudget(authority: BudgetAuthority, tracking: boolean, activeOpenWorkLimits = namedLimits,
  result: TrueFoundryBudgetPresence = { status: "checked", enforce: 0, audit: 2, soft_enforce: 0 },
  pricing?: Pick<GatewayTrueFoundryStatus, "availableModels" | "selectedModelIds" | "pricingCoverage" | "discoveryWarning">) {
  const [{ createRoot }, { TrueFoundryBudgetSettings }] = await Promise.all([import("react-dom/client"), import("./truefoundry-budget-settings")]);
  const changed: BudgetAuthority[] = [];
  const trackingChanges: boolean[] = [];
  const checks: AbortSignal[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<TrueFoundryBudgetSettings status={{ budgetAuthority: authority, trackUsageCosts: tracking,
    activeOpenWorkLimits, controlPlaneUrl: "https://provider.example.test", availableModels: [], selectedModelIds: null, ...pricing }} disabled={false}
    checkBudgets={async (signal) => { checks.push(signal); return result; }}
    onTrackCosts={(checked) => trackingChanges.push(checked)} onSetAuthority={(next) => changed.push(next)} />));
  return { container, changed, trackingChanges, checks, dispose: async () => { await act(async () => root.unmount()); container.remove(); } };
}

function byText(scope: ParentNode, selector: string, text: string) {
  const button = [...scope.querySelectorAll<HTMLElement>(selector)].find((entry) => entry.textContent?.trim() === text);
  assert.ok(button, `Could not find ${text}`);
  return button;
}

async function chooseAuthority(value: string) {
  const option = byText(document, "label", value).querySelector("input");
  assert.ok(option);
  await act(async () => option.click());
}

test("price coverage only counts selected models with a known upfront price", async () => {
  const screen = await mountedBudget("openwork", true, namedLimits, undefined, {
    availableModels: ["cached", "varies", "not-selected"].map((id) => ({ id, name: id })),
    selectedModelIds: ["cached", "varies"],
    pricingCoverage: [
      { modelId: "cached", status: "priced", source: "public_catalog", freshness: "cached", reason: null },
      { modelId: "varies", status: "target_dependent", source: "mixed", freshness: "current", reason: "different_rates" },
      { modelId: "not-selected", status: "priced", source: "public_catalog", freshness: "current", reason: null },
    ],
  });
  try {
    const budget = byText(screen.container, "legend", "Cost tracking & budget enforcement").parentElement;
    assert.ok(budget);
    assert.equal(budget.querySelector('[role="status"]')?.textContent,
      "1 of 2 selected models have an upfront price. Models without an upfront price cannot run under hard OpenWork limits.");
  } finally { await screen.dispose(); }
});

test("403 without pricing data does not report a known shortfall", async () => {
  const screen = await mountedBudget("openwork", true, namedLimits, undefined, {
    availableModels: [{ id: "model", name: "Model" }], selectedModelIds: null,
    discoveryWarning: "TrueFoundry denied model integration reads (403).",
  });
  try {
    const budget = byText(screen.container, "legend", "Cost tracking & budget enforcement").parentElement;
    assert.ok(budget);
    assert.equal(budget.querySelector('[role="status"]')?.textContent, "TrueFoundry denied model integration reads (403).");
  } finally { await screen.dispose(); }
});

test("provider delegation waits for explicit confirmation and names the OpenWork limits it bypasses", async () => {
  const screen = await mountedBudget("openwork", true);
  try {
    assert.match(screen.container.textContent ?? "", /Cost tracking & budget enforcement/);
    assert.equal(screen.checks.length, 0);
    await chooseAuthority("Provider budgets (TrueFoundry)");
    assert.deepEqual(screen.changed, []);
    const dialog = document.querySelector('[role="alertdialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent ?? "", /These OpenWork limits will stop covering TrueFoundry:/);
    assert.match(dialog.textContent ?? "", /TrueFoundry monthly capbecomes inactive/);
    assert.match(dialog.textContent ?? "", /Org daily limitstill applies to other providers/);
    assert.match(dialog.textContent ?? "", /and 2 more/);
    assert.doesNotMatch(dialog.textContent ?? "", /Additional limit/);
    assert.match(dialog.textContent ?? "", /No spending cap found in TrueFoundry.*will be uncapped/);
    assert.equal(byText(dialog, "a", "Open TrueFoundry budgets").getAttribute("href"), "https://provider.example.test");
    await act(async () => byText(dialog, "button", "Cancel").click());
    assert.deepEqual(screen.changed, []);
    await chooseAuthority("Provider budgets (TrueFoundry)");
    await act(async () => byText(document, '[role="alertdialog"] button', "Switch without a cap").click());
    assert.deepEqual(screen.changed, ["provider"]);
    assert.equal(screen.checks.length, 2);
    assert.ok(screen.checks.every((signal) => signal.aborted));
    assert.deepEqual(screen.trackingChanges, []);
  } finally { await screen.dispose(); }
});

test("delegated budgets have a status notice and OpenWork enforcement can be restored", async () => {
  const screen = await mountedBudget("provider", false);
  try {
    assert.match(screen.container.textContent ?? "", /Excluded from OpenWork limits/);
    await chooseAuthority("OpenWork limits");
    assert.deepEqual(screen.changed, []);
    await act(async () => byText(document, '[role="alertdialog"] button', "Use OpenWork limits").click());
    assert.deepEqual(screen.changed, ["openwork"]);
    assert.deepEqual(screen.trackingChanges, []);
  } finally { await screen.dispose(); }
});


test("disabling cost tracking under active OpenWork limits requires acknowledgement", async () => {
  const screen = await mountedBudget("openwork", true);
  try {
    const toggle = screen.container.querySelector<HTMLElement>('[data-testid="truefoundry-track-usage-costs"]');
    assert.ok(toggle);
    await act(async () => toggle.click());
    assert.deepEqual(screen.trackingChanges, []);
    const dialog = document.querySelector('[role="alertdialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent ?? "", /OpenWork will stop recording costs for TrueFoundry/);
    assert.match(dialog.textContent ?? "", /TrueFoundry monthly capbecomes inactive/);
    assert.match(dialog.textContent ?? "", /Org daily limitstill applies to other providers/);
    assert.equal(screen.checks.length, 0);
    await act(async () => byText(document, '[role="alertdialog"] button', "Turn off cost tracking").click());
    assert.deepEqual(screen.trackingChanges, [false]);
  } finally { await screen.dispose(); }
});


test("partial lists and unverified rules never claim the connection has no cap", async () => {
  const [{ renderToStaticMarkup }, { BudgetPresenceRow }] = await Promise.all([import("react-dom/server"), import("./truefoundry-budget-settings")]);
  const partial = renderToStaticMarkup(<BudgetPresenceRow result={{ status: "partial", enforce: 0, soft_enforce: 0, audit: 1, completeList: false, unverified: 2 }} portalUrl="https://provider.example.test" />);
  assert.match(partial, /rule list is incomplete/);
  assert.match(partial, /2 rules not verified/);
  assert.match(partial, /Spending cap not confirmed in TrueFoundry/);
  assert.doesNotMatch(partial, /will leave this connection without a spending cap/);
  assert.match(partial, /href="https:\/\/provider.example.test"/);
  const loading = renderToStaticMarkup(<BudgetPresenceRow result={null} />);
  assert.match(loading, /role="status" aria-label="Checking TrueFoundry budget rules"/);
});


test("older policy summaries keep honest wording and conditional rules keep the standard button", async () => {
  const screen = await mountedBudget("openwork", true, { provider: true, organization: true }, { status: "checked", enforce: 0, soft_enforce: 1, audit: 0 });
  try {
    await chooseAuthority("Provider budgets (TrueFoundry)");
    const dialog = document.querySelector('[role="alertdialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent ?? "", /Limits set for TrueFoundry will become inactive/);
    assert.match(dialog.textContent ?? "", /they still apply to other providers/);
    assert.match(dialog.textContent ?? "", /1 conditionally enforcing/);
    assert.match(dialog.textContent ?? "", /cannot verify which users or models these rules cover/);
    assert.doesNotMatch(dialog.textContent ?? "", /Switch without a cap/);
    byText(dialog, "button", "Use TrueFoundry budgets");
  } finally { await screen.dispose(); }
});
