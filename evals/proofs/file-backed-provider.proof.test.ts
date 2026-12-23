import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { fileBackedProvider } from "../worlds/file-backed-provider.ts";

const test = spec.world(fileBackedProvider, {
  needs: { commands: ["bun", "git"] },
  resources: { surfaces: [], services: ["mock"] },
  timeout: 240_000,
});

test("a workspace owner's file-backed custom model answers the first chat without a reload", { tags: ["agent-flow"] }, async ({ world, step, evidence }) => {
  await step("given the custom model is already listed while its endpoint file is empty", async () => {
    const listed = await world.catalogHasModel();
    evidence.recordAssertionEvidence("The model is listed", listed ? "The custom model is in the catalog before its endpoint is set." : "The custom model is missing from the catalog.", listed);
    expect(listed).toBe(true);
  });
  await step("when the owner saves the provider's endpoint file", async () => {
    await world.saveEndpoint();
    const unchanged = world.sentRequests().length === 0;
    evidence.recordAssertionEvidence("No request has been sent", `${world.sentRequests().length} requests reached the provider before chat.`, unchanged);
    expect(unchanged).toBe(true);
  });
  await step("after: the first chat gets a reply without reloading OpenCode config", async () => {
    const reply = await world.chat();
    const requests = world.sentRequests();
    const routed = requests.some(request => request.path === "/v1/chat/completions" && request.authenticated && request.model === "fixture-model");
    evidence.recordAssertionEvidence("The first chat reaches the saved endpoint", reply.error ?? `${requests.length} requests; ${routed ? "the configured endpoint received the selected model and key" : "the correct request did not arrive"}.`, reply.answered && routed);
    expect(reply).toEqual({ answered: true, error: undefined });
    expect(routed).toBe(true);
  });
});
