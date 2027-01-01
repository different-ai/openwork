import type { Seed } from "@openwork/env";
import { spec } from "@openwork/testkit";
import { expect } from "vitest";
import { ACME_MODEL, ACME_REPLY, gatewayEnvironment, record, seedAcmeGateway, startAcmeGateway, startAcmeUpstream } from "../../worlds/lib/acme-gateway.ts";
import { denForAppWeb, signedInAppWeb } from "../worlds/signed-in-app-web.ts";
import { enableOrganizationCapabilities } from "../worlds/organization-capabilities.ts";

async function chatModels(seed: Seed, locked = false) {
  const stack = new AsyncDisposableStack();
  try {
    const upstream = await startAcmeUpstream(stack);
    const gateway = await gatewayEnvironment(upstream.baseUrl);
    const env = { ...gateway.env, DEN_DEPLOYMENT: "cloud" };
    const { den, webPort } = await denForAppWeb(seed, {
      web: locked, env, org: { name: "Acme", members: { teammate: { name: "Acme member" } } },
    });
    stack.use(den);
    if (!den.database) throw new Error("The model proof needs a disposable database.");
    await startAcmeGateway(stack, den.database.url, { ...gateway, env });
    const provider = await seedAcmeGateway(den.admin, upstream);
    await enableOrganizationCapabilities(seed, den.admin, { chatModelDefaults: true, modelCredentialHealth: true }, provider.orgId);
    const primary = locked ? await seedAcmeGateway(den.admin, {
      key: crypto.randomUUID(), baseUrl: upstream.baseUrl, name: "Team Anthropic",
    }) : provider;
    if (locked) {
      const headers = { "x-openwork-org-id": provider.orgId };
      const personal = await seed.api(den.members.teammate, "/v1/me/chat-model", {
        method: "PUT", headers, body: JSON.stringify({ model: { providerId: provider.providerId, modelId: provider.modelId } }),
      });
      if (!personal.response.ok) throw new Error(`Personal default: ${personal.response.status}`);
      const result = await seed.api(den.admin, "/v1/org/default-model/everyone", {
        method: "PUT", headers, body: JSON.stringify({ model: { providerId: primary.providerId, modelId: ACME_MODEL }, locked: true }),
      });
      if (!result.response.ok) throw new Error(`Everyone’s default: ${result.response.status}`);
    }
    const teamPath = "/dashboard/members/teams/everyone?tab=models";
    const web = locked ? await seed.web({
      den, signedInAs: den.admin, startPath: teamPath, headless: true, viewport: { width: 1280, height: 1000 },
    }) : null;
    const hostToken = crypto.randomUUID();
    const { app, workspace } = await signedInAppWeb(seed, {
      den, webPort, as: "teammate", engine: "v2", name: "chat-model-defaults",
      workspacePath: seed.tmpPath("project"), headless: true,
      env: { OPENWORK_HOST_TOKEN: hostToken, VITE_OPENWORK_HOST_TOKEN: hostToken },
    });
    return {
      app, web, den, provider, primary, model: provider.modelName,
      adminProvider: `${den.ref.webUrl}/dashboard/ai-gateway/providers/${encodeURIComponent(primary.providerId)}`,
      replacement: () => upstream.key,
      preferences: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/settings/preferences`,
      home: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/session`,
      providers: `${app.webUrl}/workspace/${encodeURIComponent(workspace.workspaceId)}/settings/ai`,
      requests: () => upstream.requests.length,
      // Title and summary requests do not carry the assistant's tools.
      results: () => upstream.requests.filter(request => request.toolCount > 0).map(request => request.authenticated ? "accepted" : "rejected"),
      [Symbol.asyncDispose]: () => stack.disposeAsync(),
    };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

const test = spec.world(seed => chatModels(seed), {
  timeout: 300_000, resources: { surfaces: ["appWeb"], services: ["den"] }, needs: { commands: ["bun"] },
});

const recovery = spec.world(seed => chatModels(seed, true), {
  timeout: 600_000, resources: { surfaces: ["appWeb", "web"], services: ["den"] }, needs: { commands: ["bun", "pnpm"] },
});

recovery("a member can switch away from a rejected shared key without changing Everyone’s default", async ({ world, user, step, probe, evidence }) => {
  if (!world.web) throw new Error("The admin needs a signed-in browser.");
  const admin = user.on(world.web);
  const dashboard = probe.on(world.web);
  const lock = { role: "switch", label: "Lock the starting model" } as const;
  const lockState = async (locked: boolean) =>
    (await dashboard.dom(`[role="switch"][aria-label="Lock the starting model"][aria-checked="${locked}"]:not([disabled])`)).elements.length === 1;
  const providerState = async () => {
    const { response, body } = await probe.api(world.den.admin, `/v1/inference-providers/${world.primary.providerId}`);
    if (!response.ok || !record(body) || !record(body.inferenceProvider)) throw new Error("The admin couldn't read the provider.");
    const { credentialSets, status, modelGroups, modelIds, accessGrants, pinnedModelIds } = body.inferenceProvider;
    if (!Array.isArray(credentialSets) || credentialSets.length !== 1 || !record(credentialSets[0])) throw new Error("Expected one shared key.");
    return { problem: credentialSets[0].problem, policy: JSON.stringify({ status, modelGroups, modelIds, accessGrants, pinnedModelIds }) };
  };
  const wait = { timeoutMs: 45_000 };
  const selected = { testId: `model-option-${world.primary.providerId}-${world.primary.modelId}` };
  const alternative = { testId: `model-option-${world.provider.providerId}-${world.provider.modelId}` };
  const check = async () => {
    const { body, response } = await probe.api(world.den.members.teammate, "/v1/me/desktop-config");
    if (!response.ok || !record(body) || !record(body.chatModelDefaults)) return false;
    return body.chatModelDefaults.locked === true && record(body.chatModelDefaults.personal) &&
      body.chatModelDefaults.personal.modelId === world.provider.modelId && record(body.defaultModel) &&
      body.defaultModel.modelID === world.primary.modelId;
  };
  await user.resizeViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await step("before: Everyone’s starting model takes priority and the member keeps their saved choice", async () => {
    await admin.see(lock, wait);
    await probe.eventually(() => lockState(true), { label: "Everyone’s model is locked", within: 30_000, until: checked => checked });
    await admin.screenshot();
    await user.navigate(world.preferences);
    await user.see({ text: /Everyone’s starting model is locked/ }, wait);
    const disabled = (await probe.dom('[aria-label="Default model"]:is([disabled],[aria-disabled="true"])')).elements.length === 1;
    const preserved = await check();
    evidence.recordAssertionEvidence("The saved personal model is paused", `Locked: ${disabled}. Personal choice preserved: ${preserved}.`, disabled && preserved);
    expect(disabled && preserved).toBe(true);
    await user.screenshot();
  });
  await step("the model picker distinguishes two providers offering the same model before any requests", async () => {
    await user.navigate(world.home);
    await user.see("composer", { ...wait, editable: true });
    await user.see({ label: "Change model" }, wait);
    await user.see({ text: world.model }, wait);
    await user.click({ label: "Change model" });
    await user.see(selected, wait);
    await user.see(alternative, wait);
    const current = (await probe.dom(`[data-testid="${selected.testId}"][data-checked="true"]`)).elements.length;
    const requests = world.requests();
    evidence.recordAssertionEvidence("The locked model is selected without testing the keys", `Selected rows: ${current}. Requests: ${requests}.`, current === 1 && requests === 0);
    expect([current, requests]).toEqual([1, 0]);
    await user.screenshot();
    await user.press("Escape");
  });
  await step("when the provider rejects the first message, the member can see who can replace the key", async () => {
    await user.type("composer", "Check whether the team model is available.");
    await user.press("Enter");
    await user.see({ text: "Key rejected" }, wait);
    await user.see({ testId: "session-error-continue" }, wait);
    const results = world.results();
    evidence.recordAssertionEvidence("Only the selected provider received the failed turn", `Assistant: ${results.join(", ")}. Total requests including background tasks: ${world.requests()}.`, results.join() === "rejected");
    expect(results).toEqual(["rejected"]);
    await user.screenshot();
  });
  await step("selecting the other provider leaves the failed turn unsent", async () => {
    await user.click({ label: "Change model" });
    await user.see(alternative, wait);
    await user.click(alternative);
    await user.see({ testId: "session-error-continue" }, wait);
    const results = world.results();
    evidence.recordAssertionEvidence("Changing models sends no messages", `Requests so far: ${results.length}.`, results.join() === "rejected");
    expect(results).toEqual(["rejected"]);
    await user.screenshot();
  });
  await step("after: Continue gets exactly one reply and the lock still applies to new chats", async () => {
    await user.click({ testId: "session-error-continue" });
    await user.see({ text: ACME_REPLY }, wait);
    await user.notSee({ testId: "session-error-continue" });
    const results = world.results();
    const preserved = await check();
    evidence.recordAssertionEvidence("One failed request, one successful continuation, and both defaults intact", `${results.join(", ")}. Defaults intact: ${preserved}.`, results.join() === "rejected,accepted" && preserved);
    expect(results).toEqual(["rejected", "accepted"]);
    expect(preserved).toBe(true);
    await user.screenshot();
  });
  await step("AI Providers identifies the rejected shared credential and directs the member to an admin", async () => {
    await user.navigate(world.providers);
    await user.see({ text: "Ask an organization admin to replace this key." }, wait);
    const section = (await probe.dom('section[aria-labelledby="ai-providers-organization"]')).elements[0]?.text ?? "";
    const scoped = section.includes("Key rejected") && !section.includes("Replace key") && !/gwm_|gcs_|ipr_/.test(section);
    evidence.recordAssertionEvidence("A member cannot replace a shared key", `Shared warning with no edit action: ${scoped}.`, scoped);
    expect(scoped).toBe(true);
    await user.screenshot();
  });
  await step("the admin replaces only the shared key and the warning clears for the member", async () => {
    const before = await providerState();
    expect(before.problem).toBe("key_rejected");
    await admin.navigate(world.adminProvider);
    await admin.see({ text: /Key rejected\. Replace this key/ }, wait);
    await admin.click({ testId: "gateway-provider-replace-key" });
    await admin.see({ testId: "gateway-provider-save-key" }, wait);
    await admin.screenshot();
    const requests = world.requests();
    await admin.type({ testId: "gateway-provider-api-key" }, world.replacement(), { sensitive: true });
    await admin.click({ testId: "gateway-provider-save-key" });
    await admin.see({ text: "Key saved. The next request will use it." }, wait);
    await admin.notSee({ text: /Key rejected\. Replace this key/ });
    await admin.screenshot();
    await probe.eventually(async () => {
      const section = (await probe.dom('section[aria-labelledby="ai-providers-organization"]')).elements[0]?.text;
      return Boolean(section?.includes("Team Anthropic") && !section.includes("Key rejected"));
    }, { label: "The open AI Providers page receives the repaired key status", within: 30_000, until: cleared => cleared });
    await user.notSee({ text: "Ask an organization admin to replace this key." });
    const stillVisible = (await probe.dom('section[aria-labelledby="ai-providers-organization"]')).elements[0]?.text.includes("Team Anthropic");
    const after = await providerState();
    const repaired = before.policy === after.policy && !after.problem && stillVisible === true && requests === world.requests();
    evidence.recordAssertionEvidence("The provider, models and access stay in place, without testing the replacement",
      `Same settings: ${before.policy === after.policy}. Cleared: ${!after.problem}. Provider visible: ${stillVisible}. Extra requests: ${world.requests() - requests}.`, repaired);
    expect(repaired).toBe(true);
    await user.screenshot();
  });
  await step("unlocking restores the member’s previous choice and Undo reinstates the lock", async () => {
    await admin.navigate(`${world.den.ref.webUrl}/dashboard/members/teams/everyone?tab=models`);
    await admin.see(lock, wait);
    await admin.click(lock);
    await admin.see({ text: /Saved\. Members can use their own defaults/ }, wait);
    const { body } = await probe.api(world.den.members.teammate, "/v1/me/desktop-config");
    const restored = record(body) && record(body.defaultModel) && body.defaultModel.modelID === world.provider.modelId &&
      body.defaultModel.source === "personal" && await lockState(false);
    expect(restored).toBe(true);
    await admin.screenshot();
    await admin.click({ role: "button", label: "Undo" });
    await admin.see({ text: /Saved\. Everyone’s starting model is locked/ }, wait);
    const locked = await lockState(true) && await check();
    evidence.recordAssertionEvidence("Both choices survive a lock change", `Restored personal choice: ${restored}. Undo restored the lock: ${locked}.`, restored && locked);
    expect(locked).toBe(true);
    await admin.screenshot();
  });
});

test("a member can save a starting model without changing a teammate’s chats", async ({ world, user, step, probe, evidence }) => {
  const picker = { label: "Default model" } as const;
  const inherited = "Use my team’s default";
  const selected = async () => (await probe.dom('[aria-label="Default model"]')).elements[0]?.text ?? "";
  const enabled = async () => (await probe.dom('[aria-label="Default model"]:not([disabled]):not([aria-disabled="true"])')).elements.length === 1;
  const model = { role: "option", label: new RegExp(world.model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) } as const;
  const readChoices = () => Promise.all([world.den.members.teammate, world.den.admin].map(async session => {
    const { response, body } = await probe.api(session, "/v1/me/desktop-config");
    if (!response.ok || !record(body) || !record(body.chatModelDefaults)) throw new Error("Could not read the member’s defaults.");
    const choice = body.chatModelDefaults.personal;
    return choice === null ? "inherited" : record(choice) && choice.providerId === world.provider.providerId &&
      choice.modelId === world.provider.modelId && record(body.defaultModel) && body.defaultModel.source === "personal" ? "personal" : "unexpected";
  }));
  await user.resizeViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  await step("before: the member follows the team default", async () => {
    await user.navigate(world.preferences);
    await user.see({ text: inherited }, { timeoutMs: 45_000 });
    await probe.eventually(enabled, { label: "Model choices finish loading", within: 45_000, until: ready => ready });
    const choices = await readChoices();
    evidence.recordAssertionEvidence("Both people follow the team", `Two members: ${choices.join(", ")}.`, choices.every(choice => choice === "inherited"));
    expect(choices).toEqual(["inherited", "inherited"]);
    await user.screenshot();
  });
  await step("when the member chooses a model from AI Gateway", async () => {
    await user.click(picker);
    await user.see(model, { timeoutMs: 30_000 });
    await user.screenshot();
    await user.click(model);
    await probe.eventually(readChoices, { label: "A personal default is saved", within: 20_000, until: choices => choices[0] === "personal" });
    const choices = await readChoices();
    evidence.recordAssertionEvidence("Only this member’s default changes", `${world.model}: ${choices.join(", ")}.`, choices[0] === "personal" && choices[1] === "inherited");
    expect(choices).toEqual(["personal", "inherited"]);
  });
  await step("after: the choice survives a reload without sending a test message", async () => {
    await user.reload();
    await probe.eventually(selected, { label: "The saved model is selected", within: 30_000, until: name => name.includes(world.model) });
    const requests = world.requests();
    evidence.recordAssertionEvidence("The selected model is saved without calling the provider", `${await selected()}; ${requests} inference requests.`, requests === 0);
    expect(requests).toBe(0);
    await user.screenshot();
  });
  await step("then the member can follow the team again", async () => {
    await user.click(picker);
    await user.click({ role: "option", label: inherited });
    await probe.eventually(readChoices, { label: "The personal default is cleared", within: 20_000, until: choices => choices[0] === "inherited" });
    const choices = await readChoices();
    evidence.recordAssertionEvidence("The team default applies to both people again", `Two members: ${choices.join(", ")}.`, choices.every(choice => choice === "inherited"));
    expect(choices).toEqual(["inherited", "inherited"]);
    await user.see({ text: inherited });
    await user.screenshot();
  });
});
