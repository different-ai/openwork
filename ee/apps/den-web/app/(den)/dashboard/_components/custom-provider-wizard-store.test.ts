import assert from "node:assert/strict";
import { test } from "node:test";
import { connectionKey, createWizardStore, needsDiscovery, wizardBaseUrl } from "./custom-provider-wizard-store";

test("the Databricks preset resolves workspace URLs for discovery, testing, and saving", () => {
  const store = createWizardStore({ databricks: true, name: "Databricks", apiKey: "fixture" });
  for (const host of ["sample.cloud.databricks.com", "adb-123.4.azuredatabricks.net", "sample.gcp.databricks.com"]) {
    const state = store.getState();
    state.goTo(1);
    state.setBaseUrl(`https://${host}/`);
    assert.equal(state.next(), true);
    assert.equal(wizardBaseUrl(store.getState()), `https://${host}/ai-gateway/mlflow/v1`);
  }
  for (const invalid of ["http://sample.cloud.databricks.com", "https://sample.cloud.databricks.com.other.example", "https://sample.cloud.databricks.com/serving-endpoints"]) {
    store.getState().goTo(1);
    store.getState().setBaseUrl(invalid);
    assert.equal(store.getState().next(), false);
    assert.equal(store.getState().highlight?.kind, "field");
  }
});

test("the generic wizard preserves a custom address including a Databricks workspace root", () => {
  const store = createWizardStore({ name: "Custom", apiKey: "fixture", baseUrl: "https://sample.cloud.databricks.com" });
  assert.equal(store.getState().next(), true);
  assert.equal(wizardBaseUrl(store.getState()), "https://sample.cloud.databricks.com");
});

test("changing the catalog while fetching discards the stale list and keeps the inference URL", () => {
  const store = createWizardStore({ name: "Custom", apiKey: "fixture", baseUrl: "https://provider.example/v1" });
  const state = store.getState();
  const original = connectionKey(state);
  state.discoveryStarted(original);
  state.setDiscoverySource({ endpoint: "/catalog", listPath: "$", idPath: "$" });
  const current = connectionKey(store.getState());
  assert.notEqual(current, original);
  assert.equal(needsDiscovery(store.getState()), true);
  state.discoveryStarted(current);
  const empty = { baseUrl: state.baseUrl, status: "basic" as const, upstreamStatus: 200, reason: null, models: [] };
  state.discoveryFinished(original, empty);
  assert.equal(store.getState().discovery.state, "loading");
  state.discoveryFinished(current, empty);
  assert.equal(needsDiscovery(store.getState()), false);
  assert.equal(wizardBaseUrl(store.getState()), "https://provider.example/v1");
});
