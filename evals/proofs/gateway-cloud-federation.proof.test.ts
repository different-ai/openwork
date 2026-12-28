import { expect } from "vitest";
import { spec } from "@openwork/testkit";
import { BEDROCK_NAME, bedrockFederationWorld } from "../worlds/bedrock-guardrails.ts";
import { isRecord } from "../worlds/library.ts";

const test = spec.world(bedrockFederationWorld, { timeout: 600_000, resources: { surfaces: ["web"], services: ["den"] } });

test("an owner replaces shared Bedrock keys with a cross-account role", async ({ world, user, probe, step, evidence }) => {
  await step("before: the existing provider uses shared AWS credentials", async () => {
    await user.see({ text: "Cross-account role" }, { timeoutMs: 60_000 });
    await user.notSee({ testId: "gateway-federated-target" });
    await user.screenshot();
  });
  await step("the owner selects the role and saves the provider", async () => {
    await user.click({ text: "Cross-account role" });
    await user.see({ testId: "gateway-role-external-id" }, { timeoutMs: 20_000 });
    await user.type({ testId: "gateway-federated-target" }, "arn:aws:iam::123456789012:role/BedrockInference");
    await user.click({ testId: "gateway-provider-save" });
    await user.see({ text: BEDROCK_NAME }, { timeoutMs: 60_000 });
    await probe.eventually(async () => new URL(await probe.url()).pathname, {
      within: 60_000, label: "the editor returns to AI Gateway", until: path => path.endsWith("/dashboard/ai-gateway"),
    });
  });
  await step("after: the saved provider reopens in cross-account role mode", async () => {
    await user.navigate(world.editorUrl);
    await user.see({ testId: "gateway-federated-target" }, { timeoutMs: 60_000 });
    const { body } = await probe.api(world.den.admin, world.providerPath);
    if (!isRecord(body) || !isRecord(body.inferenceProvider)) throw new Error("Expected Bedrock provider details.");
    const credentials = body.inferenceProvider.credentials;
    const role = Array.isArray(credentials) ? credentials.find(row => isRecord(row) && row.kind === "aws_assume_role" && row.status === "active") : undefined;
    const externalId = isRecord(role) && typeof role.externalId === "string" ? role.externalId : "";
    const generatedId = /^owx_[a-z0-9]{32}$/;
    expect(externalId).toMatch(generatedId);
    await user.see({ text: externalId });
    evidence.recordAssertionEvidence("The saved role has its own external ID", "The reopened editor shows the provider's external ID that Den issued to this organization.", generatedId.test(externalId));
    await user.screenshot();
  });
});
