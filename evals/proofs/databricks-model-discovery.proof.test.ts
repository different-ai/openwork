import { spec } from "@openwork/testkit";
import { gatewayCustomProviderWorld, MATCHED_MODEL, NEW_MODEL } from "../worlds/gateway-custom-provider.ts";

const test = spec.world(gatewayCustomProviderWorld, {
  timeout: 600_000,
  resources: { surfaces: ["web"], services: ["den", "mock"] },
});

test("an admin can find Databricks and use a workspace URL in the custom provider wizard", async ({ user, step }) => {
  await step("before: find the provider in AI Gateway", async () => {
    await user.type({ testId: "gateway-provider-catalog-filter" }, "Databricks");
    await user.see({ testId: "gateway-provider-pick-databricks-ai-gateway" });
    await user.screenshot();
  });
  await step("after: the workspace URL resolves to the Databricks chat endpoint", async () => {
    await user.click({ testId: "gateway-provider-pick-databricks-ai-gateway" });
    await user.see({ text: "Workspace URL" });
    await user.type({ testId: "custom-provider-base-url" }, "https://sample.cloud.databricks.com");
    await user.see({ text: "https://sample.cloud.databricks.com/ai-gateway/mlflow/v1/chat/completions" });
    await user.screenshot();
  });
});

test("an admin saves an independent model catalog and refreshes it with the saved key", async ({ world, user, step }) => {
  await step("before: configure the model list URL and its JSON fields", async () => {
    await user.click({ testId: "gateway-provider-pick-custom" });
    await user.type({ testId: "custom-provider-name" }, "Catalog example");
    await user.type({ testId: "custom-provider-base-url" }, `${world.upstream.baseUrl}/v1`);
    await user.type({ testId: "custom-provider-api-key" }, world.upstream.key, { sensitive: true });
    await user.click({ text: "Model discovery settings" });
    await user.type({ testId: "custom-discovery-url" }, "/catalog/models");
    await user.type({ testId: "custom-discovery-list-field" }, "catalog.items", { replace: true });
    await user.type({ testId: "custom-discovery-id-field" }, "identity.key", { replace: true });
    await user.screenshot();
  });
  await step("discover a model and test chat on the inference URL", async () => {
    await user.click({ testId: "custom-provider-next" });
    await user.see({ text: /Catalog example listed 1 model/ });
    await user.click({ testId: "custom-provider-next" });
    await user.see({ text: MATCHED_MODEL });
    await user.click({ testId: "custom-model-select-all" });
    await user.click({ testId: "custom-provider-next" });
    await user.click({ testId: "custom-provider-test" });
    await user.click({ testId: "custom-provider-add" });
    await user.see({ label: "Manage Catalog example" });
  });
  await step("after: refresh the saved provider and see the newly listed model", async () => {
    world.upstream.listNewModel();
    await user.click({ label: "Manage Catalog example" });
    await user.click({ testId: "custom-provider-refetch" });
    await user.see({ text: /1 new model to add/ });
    await user.see({ text: NEW_MODEL });
    await user.screenshot();
  });
});
