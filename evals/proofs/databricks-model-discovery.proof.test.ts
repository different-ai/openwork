import { spec } from "@openwork/testkit";
import { gatewayCustomProviderWorld } from "../worlds/gateway-custom-provider.ts";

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
