import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { providerAudience } from "../worlds/provider-audience.ts";

const test = spec.world((seed) => providerAudience(seed), {
  timeout: 480_000,
  resources: { surfaces: ["appWeb"], services: ["den"] },
});
const wait = { timeoutMs: 45_000 };
const add = { role: "button", label: "Add provider" } as const;
const team = { role: "tab", label: "Organization" } as const;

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
  await step("opening Add provider while signed out offers only personal setup", async () => {
    await user.click(add);
    await user.see({ role: "option", label: "OpenAI" }, wait);
    const tabs = (await probe.dom("[role=dialog] [role=tab]")).elements.length;
    evidence.recordAssertionEvidence("No scope tabs when only one scope applies", `${tabs} tabs`, tabs === 0);
    expect(tabs).toBe(0);
    await user.screenshot();
  });
  await step("saving a personal key keeps it off the team list", async () => {
    await user.type({ label: "Search providers" }, "deepinfra");
    await user.click({ role: "option", label: /^Deep ?[Ii]nfra/ });
    await user.type({ label: "API key" }, `synthetic-${crypto.randomUUID()}`, { sensitive: true });
    await user.click({ role: "button", label: "Save key" });
    await user.see({ testId: "local-provider-deepinfra" }, wait);
    await user.see({ role: "button", label: "Sign in to see your organization’s providers" });
    const shared = (await probe.dom('[data-provider-scope="organization"]')).elements.length;
    evidence.recordAssertionEvidence("Deep Infra is personal", `${shared} team rows after saving`, shared === 0);
    expect(shared).toBe(0);
    await user.screenshot();
  });
  await step("the personal key replacement names the key before committing", async () => {
    await user.click({ role: "button", label: "Manage Deep Infra" });
    await user.click({ text: "Replace key" });
    await user.see({ text: /The previous key will be removed/ }, wait);
    await user.screenshot();
    await user.see({ role: "button", label: "Replace key" });
    await user.click({ role: "button", label: "Close" });
    await user.see({ testId: "local-provider-deepinfra" }, wait);
    expect(await world.shared()).toBe(0);
  });
  await step("a second personal account keeps the first available", async () => {
    const manage = { role: "button", label: "Manage Deep Infra" } as const;
    await user.click(manage);
    await user.click({ text: "Manage accounts" });
    await user.see({ text: "Deep Infra accounts" }, wait);
    await user.screenshot();
    await user.click({ role: "button", label: "Add another account" });
    await user.type({ label: "API key" }, `synthetic-${crypto.randomUUID()}`, { sensitive: true });
    await user.click({ role: "button", label: "Save key" });
    await user.see({ text: /2 accounts/ }, wait);
    await user.click(manage);
    await user.click({ text: "Manage accounts" });
    await user.see({ text: "Use account" }, wait);
    expect(await world.shared()).toBe(0);
    await user.screenshot();
    await user.click({ role: "button", label: "Close" });
  });
  await step("team setup asks for sign-in before accepting any provider key", async () => {
    await user.click(add);
    await user.click({ role: "button", label: "Sign in to add one for your organization" });
    await user.see({ text: /Sign in to add a provider for your organization/ }, wait);
    await user.see({ role: "button", label: "Sign in" });
    await user.see({ role: "button", label: "Create account" });
    await probe.eventually(() => probe.has("Deep Infra connected"), {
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
    await user.see(team, wait);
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
    await user.see({ role: "button", label: "Add team" }, wait);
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
    await user.notSee({ role: "button", label: "Add team" });
    await user.type({ label: "OpenAI API key" }, world.key, { sensitive: true });
    await user.click({ role: "button", label: "Test connection" });
    await user.see({ role: "button", label: "Add team" }, wait);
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
    await user.click({ role: "switch", label: "Everyone in the organization" });
    await user.click({ role: "button", label: "Add for everyone" });
    await user.see({ text: /shared with everyone at Example Studio/ }, wait);
    await user.see({ text: "OpenAI" }, wait);
    await user.see({ text: "Just for me" }, wait);
    await user.see({ testId: "local-provider-deepinfra" }, wait);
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
  await step("the owner chooses Design, adds and removes a person, and reviews the tested model", async () => {
    await user.click(add);
    await user.click(team);
    await user.see({ role: "option", label: "Anthropic" }, wait);
    await user.click({ role: "option", label: "Anthropic" });
    await user.see({ label: "Test model" }, wait);
    await user.type({ label: "Anthropic API key" }, world.key, { sensitive: true });
    await user.click({ role: "button", label: "Test connection" });
    await user.see({ role: "button", label: "Add team" }, wait);
    await probe.eventually(() => probe.has("OpenAI added"), {
      label: "The earlier success notice clears",
      within: 15_000,
      until: (visible) => !visible,
    });
    await user.click({ role: "button", label: "Add team" });
    await user.click({ role: "menuitem", label: "Design" });
    await user.click({ role: "button", label: "Add person" });
    await user.click({ role: "menuitem", label: "Studio Member" });
    await user.click({ role: "button", label: "Remove Studio Member" });
    await user.see({ role: "button", label: "Remove Design" });
    const count = await world.shared();
    evidence.recordAssertionEvidence(
      "Choosing a team does not save the second key",
      `${count} provider so far`,
      count === 1,
    );
    expect(count).toBe(1);
    await user.screenshot();
  });
  await step("the owner chooses models without opening Den", async () => {
    await user.click({ role: "button", label: /Models they can use/ });
    await user.see({ role: "switch", label: "All supported models" });
    const checked = (await probe.dom("[role=checkbox][aria-checked=true]")).elements.length;
    evidence.recordAssertionEvidence("Only the tested model starts selected", `${checked} model selected`, checked === 1);
    expect(checked).toBe(1);
    const nextModel = (await probe.dom("label:has([role=checkbox][aria-checked=false])")).elements[0]?.text.trim();
    if (!nextModel) throw new Error("Expected another model in the provider catalog");
    await user.click({ text: nextModel });
    expect((await probe.dom("[role=checkbox][aria-checked=true]")).elements).toHaveLength(2);
    await user.screenshot();
    await user.press("Escape");
  });
  await step("saving grants two models to Design and nobody else", async () => {
    await user.click({ testId: "add-organization-provider" });
    await user.see({ text: /shared with Design/ }, wait);
    const providers = await world.inventory();
    const restricted = providers.find((p) => p.id === "anthropic");
    const everyone = providers.find((p) => p.id === "openai");
    evidence.recordAssertionEvidence(
      "Only Design gets the two selected models",
      `Anthropic: ${restricted?.grants}, ${restricted?.models} models; OpenAI: ${everyone?.grants}`,
      restricted?.models === 2 && restricted.grants.join() === "Design" && everyone?.grants.join() === "organization",
    );
    expect(restricted).toMatchObject({ grants: ["Design"], models: 2 });
    expect(everyone?.grants).toEqual(["organization"]);
    await user.screenshot();
  });
  await step("a member can see the provider but cannot add another for the team", async () => {
    const member = user.on(world.member.app);
    await member.navigate(world.member.url);
    await member.see({ text: "OpenAI" }, wait);
    await member.notSee({ testId: "local-provider-deepinfra" });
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
