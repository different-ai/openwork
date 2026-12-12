import assert from "node:assert/strict";
import test from "node:test";
import { controlRows, customerNote, type MapInput } from "./control-map";

const base: MapInput = {
  gateway: false, workbot: true, computerSetup: false,
  facts: { automationRuntime: true, desktopEnabled: true, runnerConfigured: false, policy: { desktop: true, cloud: true } },
};

test("desktop does not need a runner; cloud does not require Workbot", () => {
  const [, desktop, cloud] = controlRows(base);
  assert.equal(desktop.setup, "Configured");
  assert.equal(cloud.setup, "Runner missing");
  assert.equal(cloud.policy, "Allowed");
  const [, local, hosted] = controlRows({ ...base, workbot: false, facts: { ...base.facts, desktopEnabled: false, runnerConfigured: true } });
  assert.equal(local.setup, "Desktop off");
  assert.equal(hosted.setup, "Runner configured");
  assert.equal(hosted.health, "No check yet");
});

test("runtime shutdown blocks both placements without changing policy", () => {
  const rows = controlRows({ ...base, facts: { ...base.facts, automationRuntime: false, desktopEnabled: false } });
  for (const row of rows.slice(1, 3)) {
    assert.equal(row.setup, "Runtime off");
    assert.equal(row.policy, "Allowed");
  }
});

test("Workbot retains both blockers, a provider requirement and a safe verification step", () => {
  const row = controlRows({ ...base, workbotPolicy: "Off", needsProvider: true })[3];
  const note = customerNote(row);
  assert.match(note, /headless runner/);
  assert.match(note, /specific team/);
  assert.match(note, /active provider/);
  assert.match(note, /second team/);
});

test("stale checks never count as healthy or as a grant", () => {
  const checkedAt = new Date().toISOString();
  const services: NonNullable<MapInput["services"]> = { version: 2, checking: false, checkedAt, services: [
    { id: "gateway", configured: true, state: "ready", reason: "health_verified", dependencies: [], checkedAt, lastSuccessAt: checkedAt, stale: true },
  ] };
  const inputs = { ...base, gateway: true, services };
  assert.equal(controlRows(inputs)[0].health, "Out of date");
  assert.equal(controlRows({ ...inputs, services: { ...services, checking: true } })[0].health, "Checking");
  services.services[0].stale = false;
  assert.equal(controlRows(inputs)[0].health, "Ready");
  assert.equal(controlRows(inputs)[0].policy, "Not checked");
});

test("unknown computer sizes are distinct from no configured sizes", () => {
  const inputs = { ...base, computerSetup: true };
  assert.equal(controlRows(inputs)[4].policy, "Sizes unknown");
  const computers = controlRows({ ...inputs, inventory: { total: 3, online: 2 }, facts: { ...base.facts, computerSizesConfigured: false } })[4];
  assert.equal(computers.policy, "No size presets");
  assert.equal(computers.setup, "3 registered");
  assert.equal(computers.health, "2 online");
  assert.notEqual(computers.impact, "Deployment change needed");
});
