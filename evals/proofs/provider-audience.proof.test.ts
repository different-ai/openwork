import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { providerAudience } from "../worlds/provider-audience.ts";

const test = spec.world(providerAudience, {
  timeout: 480_000,
  resources: { surfaces: ["appWeb"], services: ["den"] },
});
const wait = { timeoutMs: 45_000 };
const add = { role: "button", label: "Add provider" } as const;
const team = { role: "tab", label: "My entire organization" } as const;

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
    await user.see({ role: "button", label: "Sign in to see your organization’s providers" }, wait);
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
    await user.see({ role: "button", label: "Sign in to see your organization’s providers" });
    const shared = (await probe.dom('[data-provider-scope="organization"]')).elements.length;
    evidence.recordAssertionEvidence("Mistral is personal", `${shared} team rows after saving`, shared === 0);
    expect(shared).toBe(0);
    await user.screenshot();
  });
  await step("team setup asks for sign-in before accepting any provider key", async () => {
    await user.click(add);
    await user.click(team);
    await user.see({ text: /Sign in to add a provider for your organization/ }, wait);
    await user.see({ role: "button", label: "Sign in" });
    await user.see({ role: "button", label: "Create account" });
    await probe.eventually(() => probe.has("Mistral connected"), {
      label: "Personal connection notice clears",
      within: 15_000,
      until: (visible) => !visible,
    });
    const keys = (await probe.dom("[role=dialog] input[type=password]")).elements.length;
    evidence.recordAssertionEvidence("No team key requested before sign-in", `${keys} key fields`, keys === 0);
    expect(keys).toBe(0);
    await user.screenshot();
  });
  await step("signing in returns the owner to team setup without sharing the personal key", async () => {
    await user.click({ role: "button", label: "Paste sign-in code" });
    await user.type({ label: "Sign-in link or one-time code" }, await world.ownerGrant(), { sensitive: true });
    await user.click({ role: "button", label: "Finish sign-in" });
    await user.see({ text: "Test a connection for Example Studio, then choose who can use it." }, wait);
    await user.see({ role: "option", label: "OpenAI" }, wait);
    const count = await world.shared();
    evidence.recordAssertionEvidence("No provider was shared during sign-in", `${count} shared providers`, count === 0);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("the owner reviews who pays before saving", async () => {
    await user.click({ role: "option", label: "OpenAI" });
    await user.see({ text: /may charge for it/ }, wait);
    await probe.eventually(() => probe.has("Signed in to Example Studio"), {
      label: "Sign-in notice clears before testing",
      within: 15_000,
      until: (visible) => !visible,
    });
    await user.see({ label: "Test model" }, wait);
    const count = await world.shared();
    evidence.recordAssertionEvidence("Selecting a provider does not share it", `${count} shared connections`, count === 0);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("a rejected key cannot be saved or shared", async () => {
    await user.type({ label: "OpenAI API key" }, `synthetic-${crypto.randomUUID()}`, { sensitive: true });
    expect(world.tests).toHaveLength(0);
    await user.click({ role: "button", label: "Test connection" });
    await user.see({ text: /provider rejected this key/ }, wait);
    const count = await world.shared();
    evidence.recordAssertionEvidence(
      "One rejected test, no saved provider",
      `${world.tests.length} test; ${count} providers`,
      count === 0 && world.tests.length === 1,
    );
    expect(count).toBe(0);
    expect(world.tests).toEqual([{ provider: "openai", accepted: false }]);
    await user.screenshot();
  });
  await step("a passing test offers access choices without granting anything", async () => {
    await user.type({ label: "OpenAI API key" }, world.key, { sensitive: true });
    await user.click({ role: "button", label: "Test connection" });
    await user.see({ role: "button", label: "Add and open Den" }, wait);
    const count = await world.shared();
    expect(world.tests[1]).toEqual({ provider: "openai", accepted: true });
    evidence.recordAssertionEvidence(
      "The new key worked but is not saved",
      `${world.tests.length} tests; ${count} providers`,
      count === 0,
    );
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("changing the tested key requires a new test", async () => {
    await user.click({ role: "button", label: "Change key or model" });
    await user.see({ role: "button", label: "Test connection" });
    await user.notSee({ role: "button", label: "Add and open Den" });
    await user.type({ label: "OpenAI API key" }, world.key, { sensitive: true });
    await user.click({ role: "button", label: "Test connection" });
    await user.see({ role: "button", label: "Add and open Den" }, wait);
    const count = await world.shared();
    evidence.recordAssertionEvidence(
      "Retesting still grants no access",
      `${world.tests.length} tests; ${count} providers`,
      world.tests.length === 3 && count === 0,
    );
    expect(world.tests).toHaveLength(3);
    expect(count).toBe(0);
    await user.screenshot();
  });
  await step("after: confirming once adds one organization provider", async () => {
    await user.click({ role: "radio", label: "My entire organization" });
    await user.click({ role: "button", label: "Add for everyone" });
    await user.see({ role: "button", label: "Manage access" }, wait);
    await user.see({ text: "OpenAI" }, wait);
    await probe.eventually(() => probe.dom('[data-provider-scope="organization"]'), {
      label: "OpenAI appears under the team",
      within: 45_000,
      until: (rows) => rows.elements.some((row) => row.text.includes("OpenAI")),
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
  await step("a second provider can be saved without granting any access", async () => {
    await user.click(add);
    await user.click(team);
    await user.see({ role: "option", label: "Anthropic" }, wait);
    await user.click({ role: "option", label: "Anthropic" });
    await user.see({ label: "Test model" }, wait);
    await user.type({ label: "Anthropic API key" }, world.key, { sensitive: true });
    await user.click({ role: "button", label: "Test connection" });
    await user.see({ role: "button", label: "Add and open Den" }, wait);
    await user.click({ role: "button", label: "Add and open Den" });
    await user.see({ text: /No one has access yet/ }, wait);
    const providers = await world.inventory();
    const restricted = providers.find((p) => p.id === "anthropic")?.grants;
    const everyone = providers.find((p) => p.id === "openai")?.grants;
    evidence.recordAssertionEvidence(
      "Den has one shared provider and one with no grants",
      `OpenAI grants: ${everyone}; Anthropic grants: ${restricted}`,
      restricted === 0 && everyone === 1,
    );
    expect(restricted).toBe(0);
    expect(everyone).toBe(1);
    await user.screenshot();
  });
  await step("a member can see the provider but cannot add another for the team", async () => {
    const member = user.on(world.member.app);
    await member.navigate(world.member.url);
    await member.see({ text: "OpenAI" }, wait);
    await member.notSee({ testId: "local-provider-mistral" });
    await member.notSee({ text: "Anthropic" });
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
