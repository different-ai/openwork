import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { providerAudience } from "../worlds/provider-audience.ts";

const test = spec.world(async seed => providerAudience(seed, "signed-in"), {
  timeout: 480_000,
  resources: { surfaces: ["appWeb"], services: ["den"] },
});
const wait = { timeoutMs: 45_000 };
const change = { label: "Change model" } as const;
const connect = { role: "button", label: "Add a provider" } as const;
const picker = { testId: "composer-model-picker" } as const;
const personal = { role: "tab", label: "Personal" } as const;
const team = { role: "tab", label: "Organization" } as const;
const draft = "Compare the launch notes before we send anything.";

test("an owner keeps a draft when saving or canceling provider setup", async ({ world, user, probe, step, evidence }) => {
  const checkDraft = async (destination: "models" | "chat", shared: number) => {
    if (destination === "models") await user.see(picker, wait);
    else {
      await user.see("composer", { ...wait, editable: true });
      await probe.eventually(() => probe.dom('[data-testid="composer-model-picker"]'), { label: "The model picker is closed", within: 10_000, until: (found) => found.elements.length === 0 });
      await user.notSee(picker);
    }
    const composer = await probe.composer();
    const unchanged = composer.draftText === draft && composer.userMessageCount === 0 && composer.assistantMessageCount === 0;
    const count = await world.shared();
    evidence.recordAssertionEvidence("The original draft is unsent", `Unchanged draft: ${unchanged}. Shared providers: ${count}.`, unchanged && count === shared);
    expect(unchanged).toBe(true);
    expect(count).toBe(shared);
    await user.screenshot();
  };
  const teamForm = async () => {
    await user.click(change);
    await user.see(connect, wait);
    await user.click(connect);
    await user.see(team, wait);
    await user.click(team);
    await user.see({ role: "option", label: "OpenAI" }, wait);
    await user.click({ role: "option", label: "OpenAI" });
    await user.see({ label: "Test model" }, wait);
    await user.type({ label: "OpenAI API key" }, world.key, { sensitive: true });
  };
  await user.resizeViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await step("before: the owner has an unsent message and no shared provider", async () => {
    await user.navigate(world.chat);
    await user.see(change, wait);
    await user.type("composer", draft);
    await user.see({ text: draft }, wait);
    if ((await probe.dom('[data-testid="composer-model-picker"]')).elements.length) await user.press("Escape");
    await checkDraft("chat", 0);
  });
  await step("saving a personal key returns to the list of models", async () => {
    await user.click(change);
    await user.see(connect, wait);
    await user.click(connect);
    await user.see(personal, wait);
    await user.type({ label: "Search providers" }, "deepinfra");
    await user.click({ role: "option", label: /^Deep ?[Ii]nfra/ });
    await user.type({ label: "API key" }, `synthetic-${crypto.randomUUID()}`, { sensitive: true });
    await user.click({ role: "button", label: "Save key" });
    await user.see(picker, wait);
    await user.see({ text: "Deep Infra" }, wait);
    await checkDraft("models", 0);
  });
  await step("closing personal setup returns to the draft", async () => {
    await user.click(connect);
    await user.see(personal, wait);
    await user.press("Escape");
    await checkDraft("chat", 0);
  });
  await step("canceling organization setup neither tests nor shares the key", async () => {
    await teamForm();
    await user.click({ role: "button", label: "Cancel" });
    expect(world.tests).toHaveLength(0);
    await checkDraft("chat", 0);
  });
  await step("after: testing a key and choosing everyone returns to model selection", async () => {
    await teamForm();
    await user.click({ role: "button", label: "Test connection" });
    const everyone = { role: "switch", label: "Everyone in the organization" } as const;
    await user.see(everyone, wait);
    expect(world.tests).toEqual([{ provider: "openai", accepted: true }]);
    expect(await world.shared()).toBe(0);
    await user.click(everyone);
    await user.click({ role: "button", label: "Add for everyone" });
    await checkDraft("models", 1);
  });
});
