import { describe, expect, test } from "bun:test";

import { DenApiError, type DenExternalMcpConnection } from "../src/app/lib/den";
import { cloudCatalogStatus, cloudEngineCatalogStatus } from "../src/react-app/kernel/cloud-catalog-state";
import { cloudComposerConnectorAvailable, resolveCloudComposerPrompt } from "../src/react-app/domains/session/chat/cloud-composer-options";
import { cloudModelChoice, cloudModelOptions, latestCloudRunModel } from "../src/react-app/domains/session/chat/cloud-model-choice";
import type { ComposerSessionState } from "../src/react-app/domains/session/surface/composer-state-store";
import type { ConnectSkillCard } from "../src/react-app/domains/session/surface/connect-capability-inventory";
import { connectSkillDraft } from "../src/react-app/kernel/capability-draft";

const skill: ConnectSkillCard = {
  name: "Test skill", path: "openwork-connect://library/skill", content: "Produce a checklist.",
  origin: "openwork-connect", marketplaceName: "Library", connectCapabilityName: "plugin:fixture:checklist",
};
const skillToken = connectSkillDraft(skill);
const connection: DenExternalMcpConnection = {
  id: "test-slack", name: "Slack", url: "https://mcp.slack.com/mcp", authType: "oauth",
  credentialMode: "per_member", exposeDirectly: false, connected: false, connectedAt: null, connectedForMe: false,
};
const inventory = { skills: async () => [skill], connectors: async () => [connection] };
const draft = (text: string): ComposerSessionState => ({
  draft: text, attachments: [], mentions: {}, pasteParts: [], revertMessageId: null,
});
const noLookup = async () => { throw new Error("No inventory request expected"); };

describe("Cloud composer catalog status", () => {
  const emptyMessage = "No models are available to you for Cloud chats. Ask an admin for model access.";
  const errorMessage = "Couldn’t load models. Try again.";

  test("distinguishes loading, successful empty, and ready", () => {
    expect(cloudCatalogStatus({})).toEqual({ state: "loading", message: null, retryable: false });
    expect(cloudCatalogStatus({ hasModels: false })).toEqual({ state: "empty", message: emptyMessage, retryable: true });
    expect(cloudCatalogStatus({ hasModels: true })).toEqual({ state: "ready", message: null, retryable: false });
  });

  test("maps Den's no-models response to the access message without a retry", () => {
    const error = new DenApiError(409, "no_models_available", "Internal detail");
    expect(cloudCatalogStatus({ error })).toEqual({ state: "empty", message: emptyMessage, retryable: false });
  });

  test("maps Cloud errors without exposing internal details", () => {
    for (const code of ["cloud_catalog_unavailable", "cloud_runtime_unreachable", "cloud_runtime_failed", "cloud_model_not_configured"]) {
      const error = Object.assign(new Error("Internal detail"), { code, status: 503 });
      expect(cloudCatalogStatus({ hasModels: true, error })).toEqual({ state: "error", message: errorMessage, retryable: code !== "cloud_model_not_configured" });
    }
  });

  test("honors an explicit non-retryable response even for a normally retryable code", () => {
    const error = Object.assign(new DenApiError(503, "cloud_catalog_unavailable", "Internal detail"), { retryable: false });
    expect(cloudCatalogStatus({ error })).toEqual({ state: "error", message: errorMessage, retryable: false });
  });

  test("does not mistake placeholder provider data for a completed engine load", () => {
    const data = { all: [], connected: [], default: {} };
    expect(cloudEngineCatalogStatus({ data, error: null, isPlaceholderData: true }).state).toBe("loading");
    expect(cloudEngineCatalogStatus({ data, error: null, isPlaceholderData: false }).state).toBe("empty");
  });
});

describe("Cloud composer options", () => {
  test("resolves the selected skill from member inventory, without trusting metadata from its token", async () => {
    const untrustedToken = connectSkillDraft({ ...skill, name: "Incorrect title" });
    const text = `${untrustedToken} make a checklist ${untrustedToken}`;
    const prompt = await resolveCloudComposerPrompt(draft(text), text, inventory);
    expect(prompt.text).toBe("/test-skill make a checklist /test-skill");
    expect(prompt.promptContext).toContain("cloud_skill_get");
    expect(prompt.promptContext?.match(/plugin:fixture:checklist/g)).toHaveLength(1);
    expect(prompt.promptContext).not.toContain("Produce a checklist.");
    expect(prompt.promptContext).not.toContain("Incorrect title");
    expect(prompt.promptContext).not.toContain(skill.path);
  });

  test("keeps the usable skill text on legacy runtimes without Library tools", async () => {
    const prompt = await resolveCloudComposerPrompt(draft(skillToken), skillToken, { ...inventory, legacySkillContext: true });
    expect(prompt.promptContext).toContain("Produce a checklist.");
    expect(prompt.promptContext).not.toContain("cloud_skill_get");
  });

  test("rejects stale selections even if another skill shares the same display name", async () => {
    await expect(resolveCloudComposerPrompt(draft(skillToken), skillToken, {
      ...inventory, skills: async () => [{ ...skill, connectCapabilityName: "plugin:different:checklist" }],
    })).rejects.toThrow("selected Library skill isn’t available");
  });

  test("leaves slash paths and pasted tokens as literal text", async () => {
    const text = ["/tmp/notes.md", "[@abc](https://example.com)", skillToken].join("\n");
    await expect(resolveCloudComposerPrompt(draft("[pasted text 1]"), text, {
      skills: noLookup, connectors: noLookup,
    })).resolves.toEqual({ text });
  });

  test("allows ready shared and member connections without promising tool access", async () => {
    const text = "[connector Slack] find a thread";
    const shared: DenExternalMcpConnection = { ...connection, credentialMode: "shared", connected: true, url: "https://tools.example.com/mcp" };
    for (const entry of [connection, shared]) {
      expect(cloudComposerConnectorAvailable(entry)).toBe(true);
      const prompt = await resolveCloudComposerPrompt(draft(text), text, { skills: noLookup, connectors: async () => [entry] });
      expect(prompt.text).toBe("Slack find a thread");
      expect(prompt.promptContext).toContain("cloud_connector_search");
      expect(prompt.promptContext).toContain("cloud_connector_read");
      expect(prompt.promptContext).not.toContain("cloud_connector_call");
      expect(prompt.promptContext).toContain("does not imply access");
      expect(prompt.promptContext).toContain("honor all Den policies and approvals");
    }
  });

  test("offers supported Google reads only from a connected member account", () => {
    const google = { ...connection, nativeProviderKey: "google-workspace", connectedForMe: true };
    expect(cloudComposerConnectorAvailable(google)).toBe(true);
    expect(cloudComposerConnectorAvailable({ ...google, connectedForMe: false })).toBe(false);
    expect(cloudComposerConnectorAvailable({ ...google, credentialMode: "shared" })).toBe(false);
  });

  test("rejects unsupported native, unsafe URL and unconfigured shared references", async () => {
    const text = "[connector Slack] find a thread";
    for (const unsupported of [
      { ...connection, credentialMode: "shared" as const },
      { ...connection, nativeProviderKey: "slack" },
      { ...connection, url: "http://mcp.slack.com/mcp" },
      { ...connection, url: "https://mcp.slack.com:8080/mcp" },
      { ...connection, url: "https://user:pass@mcp.slack.com/mcp" },
    ]) {
      expect(cloudComposerConnectorAvailable(unsupported)).toBe(false);
      await expect(resolveCloudComposerPrompt(draft(text), text, {
        skills: noLookup, connectors: async () => [unsupported],
      })).rejects.toThrow("connection isn’t available in Cloud");
    }
  });
});

describe("Cloud model choices", () => {
  const catalog = {
    modelId: "gwm_default",
    agents: ["build", "plan"] as ["build", "plan"],
    models: [
      { id: "gwm_default", name: "Everyday Model", provider: "Example AI", protocol: "openai" as const },
      { id: "gwm_alternative", name: "Reasoning Model", protocol: "anthropic" as const },
    ],
  };
  const options = cloudModelOptions(catalog);

  test("a missing locked start requires an explicit choice and distinguishes providers with identical models", () => {
    const models = catalog.models.map((model, i) => ({
      ...model, name: "Same name", provider: "openai", gatewayProviderId: `ipr_${String(i).repeat(26)}`, providerName: `Provider ${i}`,
    }));
    const selectable = cloudModelOptions({ ...catalog, models, start: { source: "organization", locked: true, unavailable: true } });
    expect(selectable.map(item => [item.providerID, item.providerInstanceId, item.description])).toEqual(
      models.map(item => ["openwork", item.gatewayProviderId, item.providerName]),
    );
    expect(cloudModelChoice(selectable, catalog.modelId, undefined, null).unavailable).toBe(true);
    expect(cloudModelChoice(selectable, catalog.modelId, "gwm_alternative", null).option?.modelID).toBe("gwm_alternative");
    expect(cloudModelChoice(selectable, catalog.modelId, undefined, "gwm_default").option?.modelID).toBe("gwm_default");
  });

  test("shows names while keeping the public provider and model refs stable", () => {
    expect(options).toMatchObject([
      { providerID: "openwork", modelID: "gwm_default", title: "Everyday Model", description: "Example AI" },
      { providerID: "openwork", modelID: "gwm_alternative", title: "Reasoning Model" },
    ]);
    expect(cloudModelOptions({ modelId: "local-fixture", agents: catalog.agents })).toMatchObject([
      { providerID: "openwork", modelID: "local-fixture", title: "OpenWork" },
    ]);
  });

  const historicalModel = latestCloudRunModel([
    { modelId: "gwm_default", createdAt: "2026-12-01T00:00:00Z" },
    { modelId: "gwm_alternative", createdAt: "2026-12-01T00:00:01Z" },
    { createdAt: "2026-12-01T00:00:02Z" },
  ]);
  const legacyOptions = cloudModelOptions({ modelId: "local-fixture", agents: catalog.agents });
  const cases: {
    name: string;
    args: Parameters<typeof cloudModelChoice>;
    modelId?: string;
    unavailable?: boolean;
    empty?: boolean;
  }[] = [
    { name: "uses the advertised default even when it is not first", args: [options, "gwm_alternative", undefined, null], modelId: "gwm_alternative" },
    { name: "does not guess when the default is missing from the list", args: [options, "gwm_missing", undefined, null], unavailable: true },
    { name: "does not guess when there is no default", args: [options, undefined, undefined, null], unavailable: true },
    { name: "reports an explicitly empty model list", args: [cloudModelOptions({ ...catalog, models: [] }), catalog.modelId, undefined, null], empty: true },
    { name: "uses a valid explicit choice over the default", args: [options, catalog.modelId, "gwm_alternative", null], modelId: "gwm_alternative" },
    { name: "requests a new choice after an explicit draft choice is revoked", args: [options, "gwm_alternative", "gwm_revoked", null], unavailable: true },
    { name: "uses the latest explicit run model on reopen", args: [options, catalog.modelId, undefined, historicalModel], modelId: "gwm_alternative" },
    { name: "uses a valid explicit choice over the stored model", args: [options, catalog.modelId, "gwm_default", historicalModel], modelId: "gwm_default" },
    { name: "does not substitute when history is unknown", args: [options, catalog.modelId, undefined, undefined] },
    { name: "reports a revoked stored model as unavailable", args: [options, catalog.modelId, undefined, "gwm_revoked"], unavailable: true },
    { name: "uses the single legacy model when the list is omitted", args: [legacyOptions, "local-fixture", undefined, null], modelId: "local-fixture" },
  ];

  for (const { name, args, modelId, unavailable = false, empty = false } of cases) {
    test(name, () => {
      const choice = cloudModelChoice(...args);
      expect({ ...choice, option: choice.option?.modelID }).toEqual({ option: modelId, unavailable, empty });
    });
  }
});

test("only a matching Responses route can carry the explicitly chosen persistent model behavior", async () => {
  const { cloudTurnEffort, persistentOption } = await import("../src/app/lib/model-behavior");
  const grant = { pin: "research:1:" + "e".repeat(64), variant: "ow_persist_" + "a".repeat(24) };
  const model = { providerId: "openwork", modelId: "gwm_approved" } as const;
  const route = { id: model.modelId, name: "Astra", persistent: grant };
  const options = cloudModelOptions({ modelId: model.modelId, agents: ["build"],
    models: [{ ...route, protocol: "openai-responses" }, { ...route, id: "gwm_other", protocol: "openai" }],
  });
  const turn = persistentOption(options[0], { ...grant, current: () => true });
  if (!turn) throw new Error("Expected an approved model");
  expect(options[1].persistent).toBeUndefined();
  expect(cloudTurnEffort(model, turn, options)).toEqual({ ...model, variant: grant.variant });
  expect(() => cloudTurnEffort(model, turn, [])).toThrow("Choose another effort");
  expect(() => cloudTurnEffort({ ...model, modelId: "gwm_other" }, turn, options)).toThrow("Choose another effort");
  expect(() => cloudTurnEffort(model, { ...turn, current: () => false }, options)).toThrow("Choose another effort");
});

test("one-turn behavior IDs are bound to one Responses route and never become saved preferences", async () => {
  const { cloudTurnEffort, persistentOption, turnEffort } = await import("../src/app/lib/model-behavior");
  const choice = { pin: "team:1:" + "f".repeat(64), variant: "ow_behavior_" + "d".repeat(24), behaviorId: "review", label: "Review" };
  const model = { providerId: "openwork", modelId: "gwm_approved" } as const;
  const grant = { ...choice, current: () => true };
  const options = cloudModelOptions({ modelId: model.modelId, agents: ["build"], models: [
    { id: model.modelId, name: "Standard", protocol: "openai-responses", behaviors: [choice] },
    { id: "gwm_other", name: "Other", protocol: "openai", behaviors: [choice] },
  ] });
  const turn = persistentOption(options[0], grant);
  if (!turn) throw new Error("Missing action");
  expect(persistentOption(options[1], grant)).toBeUndefined();
  expect(persistentOption({ ...options[0], behaviors: [choice, choice] }, grant)).toBeUndefined();
  expect(persistentOption(options[0], { ...grant, behaviorId: "other" })).toBeUndefined();
  expect(turnEffort(options[0], choice.variant)).toBeNull();
  expect(cloudTurnEffort(model, turn, options)).toEqual({ ...model, variant: choice.variant });
  expect(() => cloudTurnEffort(model, turn, [{ ...options[0], behaviors: [] }])).toThrow("Choose another effort");
});
