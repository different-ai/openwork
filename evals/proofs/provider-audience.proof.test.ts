import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { providerAudience } from "../worlds/provider-audience.ts";

const test = spec.world(providerAudience, {
  timeout: 480_000,
  resources: { surfaces: ["appWeb"], services: ["den"] },
});
const wait = { timeoutMs: 45_000 };
const add = { role: "button", label: "Add provider" } as const;
const team = { role: "tab", label: "My entire team" } as const;

test("an owner chooses who can use a provider and a member cannot add one for everyone", async ({
  world,
  user,
  probe,
  step,
  evidence,
}) => {
  await user.resizeViewport({ width: 1280, height: 813, deviceScaleFactor: 1 });
  await step("before: no personal connection or team key has been added", async () => {
    await user.navigate(world.settings);
    await user.see(add, wait);
    await user.see({ role: "button", label: "Sign in to see team providers" }, wait);
    await user.notSee({ text: "OpenWork Models" });
    const count = await world.shared();
    evidence.recordAssertionEvidence("No OpenAI provider is shared", `${count} shared connections`, count === 0);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("opening Add provider defaults to Just for me", async () => {
    await user.click(add);
    await user.see({ text: "Only you can use this connection on this device." }, wait);
    const active = (await probe.dom("[role=tab][aria-selected=true]")).elements.map((e) => e.text.trim());
    evidence.recordAssertionEvidence("Team access is never preselected", active.join(", "), active.includes("Just for me"));
    expect(active).toContain("Just for me");
    await user.screenshot();
  });
  await step("saving a personal key keeps it off the team list", async () => {
    await user.click({ role: "option", label: /^Mistral/ });
    await user.type({ label: "API key" }, `synthetic-${crypto.randomUUID()}`, { sensitive: true });
    await user.click({ role: "button", label: "Save key" });
    await user.see({ testId: "local-provider-mistral" }, wait);
    await user.see({ role: "button", label: "Sign in to see team providers" });
    const shared = (await probe.dom('[data-provider-scope="organization"]')).elements.length;
    evidence.recordAssertionEvidence("Mistral is personal", `${shared} team rows after saving`, shared === 0);
    expect(shared).toBe(0);
    await user.screenshot();
  });
  await step("team setup asks for sign-in before accepting any provider key", async () => {
    await user.click(add);
    await user.click(team);
    await user.see({ text: /Sign in to add a provider for your team/ }, wait);
    await user.see({ role: "button", label: "Sign in" });
    await user.see({ role: "button", label: "Create account" });
    await probe.eventually(() => probe.has("Mistral connected"), {
      label: "Personal connection notice clears", within: 15_000, until: visible => !visible,
    });
    const keys = (await probe.dom('[role=dialog] input[type=password]')).elements.length;
    evidence.recordAssertionEvidence("No team key requested before sign-in", `${keys} key fields`, keys === 0);
    expect(keys).toBe(0);
    await user.screenshot();
  });
  await step("signing in returns the owner to team setup without sharing the personal key", async () => {
    await user.click({ role: "button", label: "Paste sign-in code" });
    await user.type({ label: "Sign-in link or one-time code" }, await world.ownerGrant(), { sensitive: true });
    await user.click({ role: "button", label: "Finish sign-in" });
    await user.see({ text: "Everyone at Example Studio can use this provider." }, wait);
    await user.see({ role: "option", label: "OpenAI" }, wait);
    const count = await world.shared();
    evidence.recordAssertionEvidence("No provider was shared during sign-in", `${count} shared providers`, count === 0);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("the owner reviews who pays before saving", async () => {
    await user.click({ role: "option", label: "OpenAI" });
    await user.see({ text: /bills the account/ }, wait);
    const count = await world.shared();
    evidence.recordAssertionEvidence("Selecting a provider does not share it", `${count} shared connections`, count === 0);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("after: confirming once adds one team provider", async () => {
    await user.type({ label: "OpenAI API key" }, `synthetic-${crypto.randomUUID()}`, { sensitive: true });
    await user.click({ role: "button", label: "Add for my entire team" });
    await user.see({ text: "OpenAI" }, wait);
    await probe.eventually(() => probe.dom('[data-provider-scope="organization"]'), {
      label: "OpenAI appears under the team", within: 45_000, until: rows => rows.elements.some(row => row.text.includes("OpenAI")),
    });
    const count = await world.shared();
    evidence.recordAssertionEvidence(
      "Exactly one OpenAI connection was created",
      `${count} shared connections`,
      count === 1,
    );
    expect(count).toBe(1);
    await user.see({ text: "OpenAI" }, wait);
    await user.screenshot();
  });
  await step("a member can see the provider but cannot add another for the team", async () => {
    const member = user.on(world.member.app);
    await member.navigate(world.member.url);
    await member.see({ text: "OpenAI" }, wait);
    await member.notSee({ testId: "local-provider-mistral" });
    await member.click(add);
    await member.click(team);
    await member.see({ text: /manages AI providers for Example Studio/ }, wait);
    const fields = (await probe.on(world.member.app).dom("[role=dialog] input")).elements.length;
    evidence.recordAssertionEvidence(
      "Members have no team key entry or provider search",
      `${fields} inputs in the team picker`,
      fields === 0,
    );
    expect(fields).toBe(0);
    await member.screenshot();
  });
});
