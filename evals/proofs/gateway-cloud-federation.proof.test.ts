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
    const saved = Array.isArray(credentials) && credentials.some(row => isRecord(row) && row.kind === "aws_assume_role" && row.status === "active");
    expect(saved).toBe(true);
    evidence.recordAssertionEvidence("The saved credential is a cross-account role", "The reopened editor shows the role and its organization external ID.", saved);
    await user.screenshot();
  });
});
