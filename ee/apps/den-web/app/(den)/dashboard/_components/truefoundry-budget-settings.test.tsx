import assert from "node:assert/strict";
import { after, test } from "node:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { BudgetAuthority } from "@openwork/types/den/inference";
import { act } from "react";

GlobalRegistrator.register({ url: "https://web.example/" });
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
after(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct);
  GlobalRegistrator.unregister();
});

async function mountedBudget(authority: BudgetAuthority, tracking: boolean) {
  const [{ createRoot }, { TrueFoundryBudgetSettings }] = await Promise.all([import("react-dom/client"), import("./truefoundry-budget-settings")]);
  const changed: BudgetAuthority[] = [];
  const trackingChanges: boolean[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<TrueFoundryBudgetSettings status={{ budgetAuthority: authority, trackUsageCosts: tracking,
    activeOpenWorkLimits: { provider: true, organization: true } }} disabled={false}
    onTrackCosts={(checked) => trackingChanges.push(checked)} onSetAuthority={(next) => changed.push(next)} />));
  return { container, changed, trackingChanges, dispose: async () => { await act(async () => root.unmount()); container.remove(); } };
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

test("provider delegation waits for explicit confirmation and names the OpenWork limits it bypasses", async () => {
  const screen = await mountedBudget("openwork", true);
  try {
    assert.match(screen.container.textContent ?? "", /Cost tracking & budget enforcement/);
    await chooseAuthority("Provider budgets (TrueFoundry)");
    assert.deepEqual(screen.changed, []);
    const dialog = document.querySelector('[role="alertdialog"]');
    assert.ok(dialog);
    assert.match(dialog.textContent ?? "", /provider and organization spending limits will no longer block requests/);
    assert.match(dialog.textContent ?? "", /Configured hard limits: provider and organization/);
    assert.match(dialog.textContent ?? "", /OpenWork will continue recording known request costs/);
    await act(async () => byText(dialog, "button", "Cancel").click());
    assert.deepEqual(screen.changed, []);
    await chooseAuthority("Provider budgets (TrueFoundry)");
    await act(async () => byText(document, '[role="alertdialog"] button', "Use TrueFoundry budgets").click());
    assert.deepEqual(screen.changed, ["provider"]);
    assert.deepEqual(screen.trackingChanges, []);
  } finally { await screen.dispose(); }
});

test("delegated budgets have a status notice and OpenWork enforcement can be restored", async () => {
  const screen = await mountedBudget("provider", false);
  try {
    assert.match(screen.container.textContent ?? "", /TrueFoundry manages hard budget enforcement/);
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
    await act(async () => byText(document, '[role="alertdialog"] button', "Turn off cost tracking").click());
    assert.deepEqual(screen.trackingChanges, [false]);
  } finally { await screen.dispose(); }
});
