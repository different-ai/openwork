import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { v2FileProviderReload } from "../worlds/v2-file-provider-reload.ts";

const test = spec.world(v2FileProviderReload, {
  needs: { commands: ["bun", "git"] },
  resources: { surfaces: [], services: ["mock"] },
  timeout: 180_000,
});

test("an owner can reload OpenCode v2 and chat with a file-backed custom model", async ({ world, step, evidence }) => {
  await step("given the custom model is listed before its endpoint is filled in", async () => {
    const listed = await world.modelIsListed();
    evidence.recordAssertionEvidence("The custom model is selectable", listed ? "The v2 model list includes the custom model." : "The model is missing from the v2 model list.", listed);
    expect(listed).toBe(true);
  });
  await step("when the owner fills in the endpoint file and reloads the engine", async () => {
    await world.saveEndpoint();
    const reloaded = await world.reload();
    const unsent = world.requestCount() === 0;
    evidence.recordAssertionEvidence("Reload finishes before chat", reloaded && unsent ? "OpenWork confirmed the reload; no chat reached the provider yet." : "The reload was not confirmed or inference ran before chat.", reloaded && unsent);
    expect(reloaded && unsent).toBe(true);
  });
  await step("after: the first chat reaches the configured endpoint and gets a reply", async () => {
    const result = await world.chat();
    const passed = result.answered && result.sentOnce && !result.missingEndpoint;
    evidence.recordAssertionEvidence("One request reaches the endpoint and answers", passed ? "The endpoint received the selected model and the file-backed key exactly once, and the chat shows its reply." : result.missingEndpoint ? "OpenCode v2 still reports a missing endpoint after reload." : "The first chat did not produce the expected request and reply.", passed);
    expect(result).toEqual({ answered: true, sentOnce: true, missingEndpoint: false });
  });
});
