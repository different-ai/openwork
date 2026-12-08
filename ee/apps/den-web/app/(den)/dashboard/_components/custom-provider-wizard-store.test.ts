import assert from "node:assert/strict";
import { test } from "node:test";
import { createWizardStore, wizardBaseUrl } from "./custom-provider-wizard-store";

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
