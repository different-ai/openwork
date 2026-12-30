import { afterAll, beforeEach, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const ownsDom = !GlobalRegistrator.isRegistered;
if (ownsDom) GlobalRegistrator.register({ url: "http://localhost/" });
const { buildModelCatalog, resolveNewChatModel } = await import("../src/react-app/domains/models/catalog");
const { readLastUsedModel, readWorkspaceDefaultModel, rememberLastUsedModel, setWorkspaceDefaultModel } = await import("../src/react-app/kernel/model-config");

const scope = { profileId: "local", runtime: "desktop:", workspaceId: "home" };
const small = { providerID: "example", modelID: "small" };
const large = { providerID: "example", modelID: "large" };
const auto = { providerID: "openwork-free", modelID: "openai/gpt-6-luna" };
const starter = { providerID: "opencode", modelID: "big-pickle" };
const available = [{ ...large, isFree: false }, { ...small, isFree: true }];
const configured = { model: starter, variant: "high" };
const base = { signedOut: true, configured, options: available, autoReady: false, connected: () => true };

beforeEach(() => window.localStorage.clear());
afterAll(async () => { if (ownsDom) await GlobalRegistrator.unregister(); });

test("a signed-out first chat picks a connected free model without inheriting a stale effort", () => {
  expect(resolveNewChatModel(base)).toEqual({ model: small, variant: null });
  expect(resolveNewChatModel({ ...base, options: [{ ...starter, isFree: true }] }).model).toEqual(starter);
  expect(resolveNewChatModel({ ...base, options: [{ ...auto, isFree: true }, ...available], autoReady: true }).model).toEqual(auto);
});

test("loading, disabled, disconnected and authorization-only models cannot receive a first send", () => {
  expect(resolveNewChatModel({ ...base, options: [] }).model).toBeNull();
  expect(resolveNewChatModel({ ...base, options: [{ ...auto, isFree: true }, { ...available[0], disabled: true },
    { ...available[1], gatewayAuthorization: { cloudProviderId: "one", credentialSetId: "two" } }] }).model).toBeNull();
  expect(resolveNewChatModel({ ...base, connected: () => false }).model).toBeNull();
  expect(resolveNewChatModel({ ...base, connected: (model) => model.modelID === "large" }).model).toEqual(large);
});

test("new chats reuse the last accepted model and effort only in its profile, workspace and project", () => {
  const project = { ...scope, projectId: "launch" };
  rememberLastUsedModel(project, large, "high");
  const recent = readLastUsedModel(project);
  expect(recent).toEqual({ model: large, variant: "high" });
  expect(readLastUsedModel(scope)).toBeNull();
  expect(readLastUsedModel({ ...project, workspaceId: "different" })).toBeNull();
  expect(readLastUsedModel({ ...project, profileId: "member" })).toBeNull();
  expect(readLastUsedModel({ ...project, runtime: "remote" })).toBeNull();
  expect(resolveNewChatModel({ ...base, recent })).toEqual(recent);
  expect(resolveNewChatModel({ ...base, recent, options: [available[1]] })).toEqual({ model: small, variant: null });
  expect(readWorkspaceDefaultModel(project)).toBeNull();
  setWorkspaceDefaultModel(project, small, null);
  rememberLastUsedModel(project, large, "high");
  expect(readWorkspaceDefaultModel(project)).toEqual({ model: small, variant: null });
});

test("sign-out removes a remembered organization model and checks the current provider policy", () => {
  const member = { providerID: "lpr_studio", modelID: "private" };
  const option = { title: "Model", behaviorTitle: "", behaviorLabel: "", behaviorDescription: "", behaviorValue: null, isFree: true };
  const runtime = [member, small, large].map(model => ({ ...option, ...model }));
  const { options } = buildModelCatalog({ runtime, signedIn: false, restrictToCloud: false, checkRestriction: () => false });
  const recent = { model: member, variant: "high" };
  expect(resolveNewChatModel({ ...base, options, recent })).toEqual({ model: small, variant: null });
  expect(resolveNewChatModel({ ...base, options, signedOut: false, recent, configured: recent })).toEqual(recent);
});
