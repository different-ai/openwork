import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { claudeAgentMissing } from "../worlds/claude-agent-provider.ts";

const test = spec.world(claudeAgentMissing, {
  timeout: 240_000,
  resources: { surfaces: ["appWeb"], services: ["mock"] },
  needs: { commands: ["bun"] },
});

test("a workspace owner can choose how to connect OpenAI on this device", async ({ world, user, probe, step, evidence }) => {
  await user.resizeViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  const openai = { role: "option", label: "OpenAI" } as const;

  await step("before: the owner can find OpenAI in the device provider list", async () => {
    await user.navigate(world.settingsUrl);
    const connect = { role: "button", label: /^(Connect a provider|Add provider)$/ } as const;
    await user.see(connect, { timeoutMs: 45_000 });
    await user.click(connect);
    await user.see(openai, { timeoutMs: 45_000 });
    const row = (await probe.dom('[role="option"][aria-label="OpenAI"]')).elements[0]?.text ?? "";
    evidence.recordAssertionEvidence("OpenAI is available to connect", row, row.includes("OpenAI"));
    expect(row).toContain("OpenAI");
    await user.screenshot();
  });

  await step("after: the owner can choose an API key or ChatGPT sign-in", async () => {
    await user.click(openai);
    await user.see({ text: "Choose how to connect" });
    const buttons = (await probe.dom('[role="dialog"] button')).elements.map(button => button.text);
    const key = buttons.some(label => /API key/i.test(label));
    const chatgpt = buttons.some(label => /ChatGPT/i.test(label));
    evidence.recordAssertionEvidence("OpenAI offers both ways to connect", buttons.filter(label => /API key|ChatGPT/i.test(label)).join(" · "), key && chatgpt);
    expect(key && chatgpt).toBe(true);
    await user.see({ text: "Sign in with ChatGPT" });
    await user.screenshot();
  });

  await step("after: a device code is available when browser sign-in fails", async () => {
    await user.click({ text: "Having trouble signing in?" });
    await user.see({ text: "Codex device code (legacy)" });
    await user.screenshot();
  });
});
