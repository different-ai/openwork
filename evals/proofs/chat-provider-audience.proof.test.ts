import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { providerAudience } from "../worlds/provider-audience.ts";

const test = spec.world((seed) => providerAudience(seed), {
  timeout: 480_000,
  resources: { surfaces: ["appWeb"], services: ["den"] },
});
const wait = { timeoutMs: 45_000 };
const connect = { role: "button", label: "Connect more providers" } as const;
const change = { label: "Change model" } as const;
const team = { role: "tab", label: "My entire organization" } as const;
const personal = { role: "tab", label: "Just for me" } as const;
const models = { testId: "composer-model-picker" } as const;

test("an owner can add personal and team providers without leaving the chat model picker", async ({
  world,
  user,
  probe,
  step,
  evidence,
}) => {
  await user.resizeViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await step("before: the owner has a draft but no team provider", async () => {
    await user.navigate(world.chat);
    await user.see(change, wait);
    await user.see({ text: "Connect a model provider" }, wait);
    await user.type("composer", "Compare the launch notes");
    await user.see({ text: "Compare the launch notes" });
    const count = await world.shared();
    evidence.recordAssertionEvidence("No providers shared yet", `${count} team connections`, count === 0);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("after: the same personal and team choices open over chat, with personal selected", async () => {
    await user.click(change);
    await user.see(connect, wait);
    await user.click(connect);
    await user.see(personal, wait);
    await user.see(team);
    await user.see({ text: "Only you can use this connection on this device." });
    const active = (await probe.dom("[role=dialog] [role=tab][aria-selected=true]")).elements.map((item) =>
      item.text.trim(),
    );
    const atChat = (await probe.hash()).includes("/session");
    evidence.recordAssertionEvidence(
      "The composer stays in chat",
      `Chat: ${atChat}; selected: ${active.join()}`,
      atChat && active.includes("Just for me"),
    );
    expect(atChat && active.includes("Just for me")).toBe(true);
    await user.screenshot();
  });
  await step("a personal connection returns to model selection without sharing the key", async () => {
    await user.click({ role: "option", label: /^Mistral/ });
    await user.type({ label: "API key" }, `synthetic-${crypto.randomUUID()}`, { sensitive: true });
    await user.click({ role: "button", label: "Save key" });
    await user.see(models, wait);
    await user.see(connect, wait);
    await user.see({ text: "Compare the launch notes" });
    await user.see({ text: "Mistral" }, wait);
    const count = await world.shared();
    evidence.recordAssertionEvidence("No team credential was created", `${count} team connections`, count === 0);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("team setup in chat requires sign-in before asking for a key", async () => {
    await user.click(connect);
    await user.see(team, wait);
    await user.click(team);
    await user.see({ text: /Sign in to add a provider for your organization/ }, wait);
    const fields = (await probe.dom("[role=dialog] input[type=password]")).elements.length;
    evidence.recordAssertionEvidence("No team key field while signed out", `${fields} password fields`, fields === 0);
    expect(fields).toBe(0);
    await user.screenshot();
  });
  await step("signing in resumes the team picker in the same chat", async () => {
    await user.click({ role: "button", label: "Paste sign-in code" });
    await user.type({ label: "Sign-in link or one-time code" }, await world.ownerGrant(), { sensitive: true });
    await user.click({ role: "button", label: "Finish sign-in" });
    await user.see({ text: "Test a connection for Example Studio, then choose who can use it." }, wait);
    await user.see({ role: "option", label: "OpenAI" }, wait);
    const route = await probe.hash();
    const resumed = route.includes("/session") && !route.includes("addProvider");
    evidence.recordAssertionEvidence("Team setup returned to chat, not Settings", `Chat resumed: ${resumed}`, resumed);
    expect(resumed).toBe(true);
    await user.screenshot();
  });
  await step("adding for everyone returns to the model list with one team connection", async () => {
    await user.click({ role: "option", label: "OpenAI" });
    await user.see({ label: "Test model" }, wait);
    await user.type({ label: "OpenAI API key" }, world.key, { sensitive: true });
    await user.click({ role: "button", label: "Test connection" });
    await user.see({ role: "switch", label: "Everyone in the organization" }, wait);
    expect(await world.shared()).toBe(0);
    await user.click({ role: "switch", label: "Everyone in the organization" });
    await user.click({ role: "button", label: "Add for everyone" });
    await user.see(models, wait);
    const count = await world.shared();
    evidence.recordAssertionEvidence("One shared provider was saved", `${count} team connections`, count === 1);
    expect(count).toBe(1);
    await user.screenshot();
  });
  await step("a regular member cannot add a team key from chat", async () => {
    const member = user.on(world.member.app);
    await member.navigate(world.member.chat);
    await member.see(change, wait);
    await member.type("composer", "Review the launch notes");
    await member.see({ text: "Review the launch notes" });
    await member.click(change);
    await member.see(connect, wait);
    await member.click(connect);
    await member.see(team, wait);
    await member.click(team);
    await member.see({ text: /manages AI providers for Example Studio/ }, wait);
    const fields = (await probe.on(world.member.app).dom("[role=dialog] input")).elements.length;
    evidence.recordAssertionEvidence(
      "Member sees the owner instead of the key form",
      `${fields} input fields`,
      fields === 0,
    );
    expect(fields).toBe(0);
    await member.screenshot();
  });
});
