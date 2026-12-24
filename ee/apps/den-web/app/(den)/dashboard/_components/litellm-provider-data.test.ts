import assert from "node:assert/strict";
import { test } from "node:test";
import type { GatewayLiteLlmStatus, GatewayModelGroup } from "@openwork/types/den/gateway";
import { signInBrand, type LibraryModelProvider } from "./library-models";
import {
  EMPTY_LITELLM_ENTRA, EMPTY_LITELLM_OIDC, buildLiteLlmCreateBody, buildLiteLlmOidcUpdateBody, isLiteLlmSignInMode, liteLlmOidcError, liteLlmOidcUpdateSignsPeopleOut, normalizeLiteLlmOidcIssuer, suggestedLiteLlmOidcIssuer, type LiteLlmOidcInput, buildLiteLlmEntraUpdateBody, liteLlmAccessGroupId, liteLlmAccessTitle, liteLlmCreateError, liteLlmEntraError,
  liteLlmEntraUpdateSignsPeopleOut, liteLlmModeLabel, liteLlmModeOptions, liteLlmSpendLabel, liteLlmStatusMode, parseLiteLlmModelList, type LiteLlmCreateInput, type LiteLlmEntraInput, type LiteLlmMode,
} from "./litellm-provider-data";

const TENANT = "11111111-2222-4333-8444-555555555555";
const CLIENT = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const entra: LiteLlmEntraInput = { tenantId: TENANT, clientId: CLIENT, clientSecret: "client-secret-fixture", scope: `api://${CLIENT}/access`, models: "gpt-fixture\nclaude-fixture" };
const everyone = { allMembers: true, memberIds: [], teamIds: [] };

function keyInput(mode: "org" | "member" | "issued"): LiteLlmCreateInput {
  return { name: "LiteLLM", baseUrl: " https://litellm.example.com ", mode, apiKey: " sk-fixture ", access: everyone, issueStrategy: "mirror", mirrorFallback: "error" };
}

test("Microsoft sign-in is offered alongside every key mode", () => {
  assert.deepEqual(liteLlmModeOptions(), [
    { value: "org", label: "One organization key" },
    { value: "member", label: "Each person's own key" },
    { value: "issued", label: "OpenWork creates keys" },
    { value: "entra", label: "Microsoft sign-in" },
  ]);
});

test("the three key modes send exactly what they sent before Microsoft sign-in existed", () => {
  assert.deepEqual(buildLiteLlmCreateBody(keyInput("org")), { name: "LiteLLM", baseUrl: "https://litellm.example.com", mode: "org", apiKey: "sk-fixture", allMembers: true });
  assert.deepEqual(buildLiteLlmCreateBody(keyInput("member")), { name: "LiteLLM", baseUrl: "https://litellm.example.com", mode: "member", apiKey: "sk-fixture", allMembers: true });
  assert.deepEqual(buildLiteLlmCreateBody(keyInput("issued")), { name: "LiteLLM", baseUrl: "https://litellm.example.com", mode: "issued", issueStrategy: "mirror", mirrorFallback: "error", apiKey: "sk-fixture", allMembers: true });
  // Unsaved Microsoft sign-in fields never leak into a key mode's request.
  assert.deepEqual(buildLiteLlmCreateBody({ ...keyInput("member"), entra }), buildLiteLlmCreateBody(keyInput("member")));
  assert.equal(liteLlmCreateError(keyInput("org")), null);
  assert.equal(liteLlmCreateError({ ...keyInput("member"), apiKey: " " }), "Paste a LiteLLM admin key so OpenWork can read your models and teams.");
});

test("Microsoft sign-in sends the app registration, one scope and the model list, and no LiteLLM key", () => {
  const body = buildLiteLlmCreateBody({ ...keyInput("org"), mode: "entra", access: { allMembers: false, memberIds: ["om_1", "om_1"], teamIds: ["tm_1"] },
    entra: { tenantId: ` ${TENANT.toUpperCase()} `, clientId: ` ${CLIENT} `, clientSecret: " client-secret-fixture ", scope: ` api://${CLIENT}/access `, models: "gpt-fixture\n\n claude-fixture ,gpt-fixture" } });
  assert.deepEqual(body, {
    name: "LiteLLM", baseUrl: "https://litellm.example.com", mode: "entra", oauthTenantId: TENANT, oauthClientId: CLIENT, oauthClientSecret: "client-secret-fixture",
    oauthScope: `api://${CLIENT}/access`, modelIds: ["gpt-fixture", "claude-fixture"], memberIds: ["om_1"], teamIds: ["tm_1"],
  });
  assert.equal("apiKey" in body, false);
});

test("Microsoft sign-in settings are checked before they are sent", () => {
  const input = (overrides: Partial<LiteLlmEntraInput>): LiteLlmCreateInput => ({ ...keyInput("org"), mode: "entra", apiKey: "", entra: { ...entra, ...overrides } });
  assert.equal(liteLlmCreateError(input({})), null);
  assert.equal(liteLlmCreateError({ ...keyInput("org"), mode: "entra", apiKey: "" }), liteLlmEntraError(EMPTY_LITELLM_ENTRA));
  assert.match(liteLlmCreateError(input({ tenantId: "contoso.onmicrosoft.com" })) ?? "", /directory \(tenant\) ID/);
  assert.match(liteLlmCreateError(input({ clientId: " " })) ?? "", /application \(client\) ID/);
  assert.match(liteLlmCreateError(input({ clientSecret: "" })) ?? "", /client secret/);
  // Tokens LiteLLM cannot validate are refused with what to enter instead.
  for (const scope of ["User.Read", "https://graph.microsoft.com/User.Read", "https://graph.microsoft.com/.default", "00000003-0000-0000-c000-000000000000/.default"]) {
    assert.match(liteLlmCreateError(input({ scope })) ?? "", /Microsoft Graph/, scope);
  }
  assert.match(liteLlmCreateError(input({ scope: "https://cognitiveservices.azure.com/.default" })) ?? "", /Azure Cognitive Services/);
  assert.match(liteLlmCreateError(input({ scope: "openid" })) ?? "", /OpenWork adds openid itself/);
  for (const scope of ["", `api://${CLIENT}`, `api://${CLIENT}/`, `api://${CLIENT}/access offline_access`]) {
    assert.notEqual(liteLlmCreateError(input({ scope })), null, scope);
  }
  for (const scope of [`api://${CLIENT}/access`, `api://${CLIENT}/.default`, "api://litellm-production/Models.Invoke", "https://contoso.onmicrosoft.com/litellm/user_impersonation"]) {
    assert.equal(liteLlmCreateError(input({ scope })), null, scope);
  }
  assert.match(liteLlmCreateError(input({ models: " \n " })) ?? "", /at least one LiteLLM model name/);
  assert.match(liteLlmCreateError(input({ models: "openai/*" })) ?? "", /not wildcards/);
  // A saved provider keeps its client secret unless a new one is typed.
  assert.equal(liteLlmEntraError({ ...entra, clientSecret: "" }, true), null);
});

test("a model list is one name per line, without blanks or repeats", () => {
  assert.deepEqual(parseLiteLlmModelList("gpt-fixture\r\n  claude-fixture \n\ngpt-fixture, sonnet-fixture"), ["gpt-fixture", "claude-fixture", "sonnet-fixture"]);
  assert.deepEqual(parseLiteLlmModelList("  "), []);
});

test("saving an edit sends only what changed, and says when it signs people out", () => {
  const saved: LiteLlmEntraInput = { ...entra, clientSecret: "" };
  assert.equal(buildLiteLlmEntraUpdateBody(saved, saved), null);
  assert.equal(buildLiteLlmEntraUpdateBody(saved, { ...saved, tenantId: TENANT.toUpperCase(), models: "gpt-fixture\nclaude-fixture\n" }), null);

  const models = buildLiteLlmEntraUpdateBody(saved, { ...saved, models: "gpt-fixture" });
  assert.deepEqual(models, { modelIds: ["gpt-fixture"] });
  assert.equal(liteLlmEntraUpdateSignsPeopleOut(models ?? {}), false);

  const secret = buildLiteLlmEntraUpdateBody(saved, { ...saved, clientSecret: " rotated-secret-fixture " });
  assert.deepEqual(secret, { oauthClientSecret: "rotated-secret-fixture" });
  assert.equal(liteLlmEntraUpdateSignsPeopleOut(secret ?? {}), true);

  const everything = buildLiteLlmEntraUpdateBody(saved, { tenantId: "99999999-2222-4333-8444-555555555555", clientId: "another-client", clientSecret: "", scope: "api://another-client/access", models: saved.models });
  assert.deepEqual(everything, { oauthTenantId: "99999999-2222-4333-8444-555555555555", oauthClientId: "another-client", oauthScope: "api://another-client/access" });
  assert.equal(liteLlmEntraUpdateSignsPeopleOut(everything ?? {}), true);
});

test("a saved provider is shown in the mode it was added with", () => {
  assert.equal(liteLlmStatusMode({ mode: "org", keySource: null }), "org");
  assert.equal(liteLlmStatusMode({ mode: "member", keySource: "personal" }), "member");
  assert.equal(liteLlmStatusMode({ mode: "member", keySource: null }), "member");
  assert.equal(liteLlmStatusMode({ mode: "member", keySource: "issued" }), "issued");
  assert.equal(liteLlmStatusMode({ mode: "member", keySource: "entra" }), "entra");

  const modes: LiteLlmMode[] = ["org", "member", "issued", "entra"];
  assert.deepEqual(modes.map(liteLlmModeLabel), ["One organization key", "Each person's own key", "OpenWork creates keys", "Microsoft sign-in"]);
  assert.deepEqual(modes.map(liteLlmAccessTitle), ["Who can use it", "Who can connect a key", "Who gets a key", "Who can sign in"]);
  assert.equal(liteLlmSpendLabel({ spendTracking: true }), "Tracked, priced from LiteLLM");
  assert.equal(liteLlmSpendLabel({ spendTracking: false }), "Not tracked, LiteLLM budgets each key");
  assert.equal(liteLlmSpendLabel({ spendTracking: false, keySource: "personal" }), "Not tracked, LiteLLM budgets each key");
  assert.equal(liteLlmSpendLabel({ spendTracking: false, keySource: "entra" }), "Not tracked, LiteLLM budgets each person");
});

test("access to a Microsoft sign-in provider is the group that holds its model list", () => {
  const status: GatewayLiteLlmStatus = { mode: "member", keySource: "entra", issueStrategy: null, mirrorFallback: null, issuedMemberCount: 0, attentionCount: 0, attention: [], baseUrl: null, spendTracking: false,
    hasSyncKey: false, lastSyncedAt: null, lastSyncError: null, modelCount: 2, teamCount: 0, connectedMemberCount: 0 };
  const modelGroups: GatewayModelGroup[] = [{ id: "gmg_all", name: "All LiteLLM models", description: null, status: "active", modelIds: ["gpt-fixture", "claude-fixture"] }];
  assert.equal(liteLlmAccessGroupId({ litellm: status, modelGroups }), "gmg_all");
});

test("the library names the account a person signs in with", () => {
  const microsoft: LibraryModelProvider["memberSets"][number] = { providerId: "ipr_1", signInMethod: "microsoft", credentialSetId: "gcs_1", providerName: "LiteLLM", name: "Microsoft sign-in", ready: false, hasAccess: true, hasCredential: false,
    configurationRequired: false, authorizationRevision: null, accountEmail: null };
  assert.equal(signInBrand({ providerKey: "litellm", memberSets: [microsoft] }), "Microsoft");
  assert.equal(signInBrand({ providerKey: "litellm", memberSets: [] }), "your account");
  assert.equal(signInBrand({ providerKey: "litellm" }), "your account");
  // Providers with one sign-in are named by the provider, as before.
  assert.equal(signInBrand({ providerKey: "google-vertex", memberSets: [microsoft] }), "Google");
  assert.equal(signInBrand({ providerKey: "amazon-bedrock" }), "AWS");
  assert.equal(signInBrand({ providerKey: "microsoft-foundry" }), "Microsoft");
});

const ISSUER = "https://sso.example.test/oauth2/default";
const oidc: LiteLlmOidcInput = { issuer: ISSUER, clientId: "company-client-fixture", clientSecret: "client-secret-fixture", scope: "litellm.access", models: "gpt-fixture\nclaude-fixture" };

test("company SSO sign-in is offered only when the organization has it", () => {
  assert.deepEqual(liteLlmModeOptions({ companySso: false }), liteLlmModeOptions());
  assert.deepEqual(liteLlmModeOptions({ companySso: true }).map((option) => option.value), ["org", "member", "issued", "entra", "oidc"]);
  assert.equal(liteLlmModeOptions({ companySso: true }).at(-1)?.label, "Company SSO sign-in");
  assert.equal(isLiteLlmSignInMode("oidc"), true);
  assert.equal(isLiteLlmSignInMode("entra"), true);
  assert.equal(isLiteLlmSignInMode("member"), false);
});

test("company SSO sign-in sends the issuer, the app, one API scope and the model list, and no LiteLLM key", () => {
  const body = buildLiteLlmCreateBody({ ...keyInput("org"), mode: "oidc", apiKey: "", entra,
    oidc: { issuer: ` ${ISSUER}/ `, clientId: " company-client-fixture ", clientSecret: " client-secret-fixture ", scope: " litellm.access ", models: "gpt-fixture\n gpt-fixture" } });
  assert.deepEqual(body, {
    name: "LiteLLM", baseUrl: "https://litellm.example.com", mode: "oidc", oidcIssuer: ISSUER, oidcScope: "litellm.access",
    oauthClientId: "company-client-fixture", oauthClientSecret: "client-secret-fixture", modelIds: ["gpt-fixture"], allMembers: true,
  });
  assert.equal("apiKey" in body, false);
  assert.equal("oauthTenantId" in body, false);
  // Unsaved company sign-in fields never leak into another mode's request.
  assert.deepEqual(buildLiteLlmCreateBody({ ...keyInput("member"), oidc }), buildLiteLlmCreateBody(keyInput("member")));
  assert.deepEqual(buildLiteLlmCreateBody({ ...keyInput("org"), mode: "entra", apiKey: "", entra, oidc }), buildLiteLlmCreateBody({ ...keyInput("org"), mode: "entra", apiKey: "", entra }));
});

test("company SSO sign-in settings are checked before they are sent", () => {
  const input = (overrides: Partial<LiteLlmOidcInput>): LiteLlmCreateInput => ({ ...keyInput("org"), mode: "oidc", apiKey: "", oidc: { ...oidc, ...overrides } });
  assert.equal(liteLlmCreateError(input({})), null);
  assert.equal(liteLlmCreateError({ ...keyInput("org"), mode: "oidc", apiKey: "" }), liteLlmOidcError(EMPTY_LITELLM_OIDC));
  for (const issuer of ["", "sso.example.test", "ftp://sso.example.test", "https://user:pass@sso.example.test", "https://sso.example.test/?a=1", "https://sso.example.test/#x"]) {
    assert.match(liteLlmCreateError(input({ issuer })) ?? "", /issuer URL/, issuer);
  }
  assert.match(liteLlmCreateError(input({ clientId: " " })) ?? "", /client ID/);
  assert.match(liteLlmCreateError(input({ clientSecret: "" })) ?? "", /client secret/);
  assert.notEqual(liteLlmCreateError(input({ scope: "" })), null);
  assert.notEqual(liteLlmCreateError(input({ scope: "openid" })), null);
  assert.match(liteLlmCreateError(input({ models: "openai/*" })) ?? "", /not wildcards/);
  assert.equal(liteLlmOidcError({ ...oidc, clientSecret: "" }, true), null);
});

test("an issuer is stored as tokens name it", () => {
  assert.equal(normalizeLiteLlmOidcIssuer(` ${ISSUER}// `), ISSUER);
});

test("Okta's own sign-in server is swapped for its default authorization server, other issuers are kept", () => {
  assert.equal(suggestedLiteLlmOidcIssuer("https://example.okta.com"), "https://example.okta.com/oauth2/default");
  assert.equal(suggestedLiteLlmOidcIssuer("https://example.okta.com/"), "https://example.okta.com/oauth2/default");
  assert.equal(suggestedLiteLlmOidcIssuer("https://example.oktapreview.com"), "https://example.oktapreview.com/oauth2/default");
  assert.equal(suggestedLiteLlmOidcIssuer("https://example.okta.com/oauth2/aus123"), "https://example.okta.com/oauth2/aus123");
  assert.equal(suggestedLiteLlmOidcIssuer("https://login.example.test/realms/company"), "https://login.example.test/realms/company");
  assert.equal(suggestedLiteLlmOidcIssuer("https://notokta.com"), "https://notokta.com");
});

test("saving a company sign-in edit sends only what changed, and says when it signs people out", () => {
  const saved: LiteLlmOidcInput = { ...oidc, clientSecret: "" };
  assert.equal(buildLiteLlmOidcUpdateBody(saved, saved), null);
  assert.equal(buildLiteLlmOidcUpdateBody(saved, { ...saved, issuer: `${ISSUER}/` }), null);
  const models = buildLiteLlmOidcUpdateBody(saved, { ...saved, models: "gpt-fixture" });
  assert.deepEqual(models, { modelIds: ["gpt-fixture"] });
  assert.equal(liteLlmOidcUpdateSignsPeopleOut(models ?? {}), false);
  for (const [change, body] of [
    [{ issuer: "https://other.example.test/oauth2/default" }, { oidcIssuer: "https://other.example.test/oauth2/default" }],
    [{ clientId: "another-client" }, { oauthClientId: "another-client" }],
    [{ clientSecret: " rotated " }, { oauthClientSecret: "rotated" }],
    [{ scope: "litellm.other" }, { oidcScope: "litellm.other" }],
  ] as const) {
    const update = buildLiteLlmOidcUpdateBody(saved, { ...saved, ...change });
    assert.deepEqual(update, body);
    assert.equal(liteLlmOidcUpdateSignsPeopleOut(update ?? {}), true);
  }
});

test("a company sign-in provider is shown in its mode, and spends like Microsoft sign-in", () => {
  assert.equal(liteLlmStatusMode({ mode: "member", keySource: "oidc" }), "oidc");
  assert.equal(liteLlmModeLabel("oidc"), "Company SSO sign-in");
  assert.equal(liteLlmAccessTitle("oidc"), "Who can sign in");
  assert.equal(liteLlmSpendLabel({ spendTracking: false, keySource: "oidc" }), "Not tracked, LiteLLM budgets each person");
  const company: LibraryModelProvider["memberSets"][number] = { providerId: "ipr_1", signInMethod: "oidc", credentialSetId: "gcs_1", providerName: "LiteLLM", name: "Company sign-in", ready: false, hasAccess: true, hasCredential: false,
    configurationRequired: false, authorizationRevision: null, accountEmail: null };
  assert.equal(signInBrand({ providerKey: "litellm", memberSets: [company] }), "Company SSO");
});
