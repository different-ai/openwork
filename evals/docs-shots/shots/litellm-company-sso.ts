import { clickButton, denFetch, fill } from "@openwork/behaviors";
import type { DenSession } from "@openwork/behaviors";
import { ACME_IDP_CLIENT_ID, ACME_IDP_CLIENT_SECRET, ACME_IDP_MODELS, ACME_IDP_SCOPE } from "../acme-idp.ts";
import type { AcmeIdp, AcmeIdpAnswer } from "../acme-idp.ts";
import { provider } from "../ctx.ts";
import type { Provider } from "../ctx.ts";
import { inPage } from "../inpage.ts";
import { org } from "../seed.ts";
import type { SeededOrg } from "../seed.ts";
import { denWeb } from "../surfaces.ts";
import type { DenWebSurface } from "../surfaces.ts";
import { shot } from "./shot.ts";

/**
 * "Sign in to LiteLLM with your company SSO" docs (private alpha): the Add
 * LiteLLM form, the provider's setup checklist after real sign-ins against
 * Acme's identity provider stand-in, and the pages a person sees in the
 * browser when they sign in.
 */

const MEMBER_PAGE = { width: 640, height: 820, deviceScaleFactor: 2 };
const CHECKLIST = { width: 1040, height: 900, deviceScaleFactor: 2 };
const CHECKLIST_CLIP = { selector: '[data-testid="litellm-oidc-setup"]', padding: 10 };

interface CompanySso {
  organization: SeededOrg;
  idp: AcmeIdp;
  admin: DenSession;
  providerId: string;
  cookies: { name: string; value: string }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(value: unknown, key: string): string {
  const field = isRecord(value) ? value[key] : undefined;
  return typeof field === "string" ? field : "";
}

function orgHeaders(admin: DenSession, orgId: string): Record<string, string> {
  return { authorization: `Bearer ${admin.token}`, "x-openwork-org-id": orgId };
}

/** The docs organization with the private-alpha flag on, as a platform administrator sets it. */
const companySsoOrg = provider(async (ctx) => {
  const organization = await ctx.use(org);
  const admin = organization.den.admin;
  const route = `/v1/admin/organizations/${encodeURIComponent(organization.orgId)}/capabilities`;
  const result = await denFetch(admin, route, {
    method: "PUT",
    headers: { authorization: `Bearer ${admin.token}` },
    body: JSON.stringify({ capabilities: { ssoModelSignIn: true } }),
  });
  if (!result.response.ok) {
    throw new Error(`PUT ${route} failed: HTTP ${result.response.status} ${result.text.slice(0, 500)}`);
  }
  return organization;
});

async function signedInCookies(admin: DenSession): Promise<{ name: string; value: string }[]> {
  const result = await denFetch(admin, "/api/auth/sign-in/email", {
    method: "POST",
    body: JSON.stringify({ email: admin.email, password: admin.password }),
  });
  const cookies = result.response.headers.getSetCookie().map((header) => {
    const pair = header.split(";")[0] ?? "";
    const split = pair.indexOf("=");
    return { name: pair.slice(0, split), value: pair.slice(split + 1) };
  }).filter((cookie) => cookie.name && cookie.value);
  if (!result.response.ok || cookies.length === 0) {
    throw new Error(`Signing in to Den for a browser session failed: HTTP ${result.response.status} ${result.text.slice(0, 300)}`);
  }
  return cookies;
}

/** Acme's LiteLLM provider with Company SSO sign-in, saved through the API as the admin form does. */
const companySso = provider(async (ctx): Promise<CompanySso> => {
  const organization = await ctx.use(companySsoOrg);
  const idp = organization.world.idp;
  if (!idp) throw new Error("Company SSO docs need the local Acme identity provider stand-in.");
  const admin = organization.den.admin;
  const created = await denFetch(admin, "/v1/inference-providers/litellm", {
    method: "POST",
    headers: orgHeaders(admin, organization.orgId),
    body: JSON.stringify({
      name: "Acme LiteLLM",
      baseUrl: idp.url,
      mode: "oidc",
      oidcIssuer: idp.issuer,
      oauthClientId: ACME_IDP_CLIENT_ID,
      oauthClientSecret: ACME_IDP_CLIENT_SECRET,
      oidcScope: ACME_IDP_SCOPE,
      modelIds: ACME_IDP_MODELS,
      allMembers: true,
    }),
  });
  const providerId = stringField(isRecord(created.body) ? created.body.inferenceProvider : null, "id");
  if (created.response.status !== 201 || !providerId) {
    throw new Error(`Adding the company SSO LiteLLM provider failed: HTTP ${created.response.status} ${created.text.slice(0, 500)}`);
  }
  return { organization, idp, admin, providerId, cookies: await signedInCookies(admin) };
});

/** The Den web page a person's Connect opens, as OpenWork's Connect button starts it. */
async function startConnect(sso: CompanySso): Promise<URL> {
  const route = `/v1/inference-providers/${encodeURIComponent(sso.providerId)}/oauth/start`;
  const started = await denFetch(sso.admin, route, {
    headers: { ...orgHeaders(sso.admin, sso.organization.orgId), accept: "application/json" },
  });
  const authUrl = stringField(started.body, "authUrl");
  if (!started.response.ok || !authUrl) throw new Error(`GET ${route} failed: HTTP ${started.response.status} ${started.text.slice(0, 300)}`);
  return new URL(authUrl);
}

/** One whole sign-in outside the browser: Connect, the identity provider's answer, and the callback. */
async function signInOnce(sso: CompanySso, answer: AcmeIdpAnswer): Promise<void> {
  sso.idp.answer = answer;
  const cookie = sso.cookies.map((entry) => `${entry.name}=${entry.value}`).join("; ");
  const attempt = (await startConnect(sso)).searchParams.get("attempt") ?? "";
  const start = await denFetch(sso.admin, `/v1/inference-providers/oauth/browser-start?attempt=${encodeURIComponent(attempt)}`, {
    headers: { cookie, accept: "application/json" },
  });
  const authorizeUrl = stringField(start.body, "authUrl");
  if (!start.response.ok || !authorizeUrl) throw new Error(`Starting company sign-in failed: HTTP ${start.response.status} ${start.text.slice(0, 300)}`);
  const authorize = await fetch(authorizeUrl, { redirect: "manual" });
  const callback = authorize.headers.get("location");
  if (authorize.status !== 302 || !callback) throw new Error(`The identity provider stand-in did not redirect back: HTTP ${authorize.status}.`);
  const done = await fetch(callback, { headers: { cookie, origin: sso.admin.webUrl } });
  await done.text();
}

/** The admin's browser, signed in to Den web and holding a Den session cookie as a browser that signed in does. */
const browser = provider(async (ctx): Promise<DenWebSurface> => {
  await ctx.use(companySsoOrg);
  return ctx.use(denWeb({ org, as: "admin" }));
});

const signedInBrowser = provider(async (ctx): Promise<DenWebSurface> => {
  const sso = await ctx.use(companySso);
  const surface = await ctx.use(browser);
  for (const cookie of sso.cookies) {
    await surface.client.send("Network.setCookie", { ...cookie, url: sso.admin.apiUrl, path: "/", httpOnly: true });
  }
  return surface;
});

type ProviderPageSurface = DenWebSurface & { providerPath: string };
type ConnectSurface = DenWebSurface & { connectPath: string };

/** The provider page after the sign-in a scene needs; null keeps the provider as saved, before anyone signs in. */
function providerPageAfter(answer: AcmeIdpAnswer | null): Provider<ProviderPageSurface> {
  return provider(async (ctx) => {
    const sso = await ctx.use(companySso);
    const surface = await ctx.use(signedInBrowser);
    if (answer) await signInOnce(sso, answer);
    return { ...surface, providerPath: `/dashboard/ai-gateway/providers/${encodeURIComponent(sso.providerId)}` };
  });
}

/** A fresh Connect page for one sign-in, with the identity provider set to give `answer`. */
function connectPage(answer: AcmeIdpAnswer): Provider<ConnectSurface> {
  return provider(async (ctx) => {
    const sso = await ctx.use(companySso);
    const surface = await ctx.use(signedInBrowser);
    sso.idp.answer = answer;
    const url = await startConnect(sso);
    return { ...surface, connectPath: `${url.pathname}${url.search}` };
  });
}

async function fillCompanySsoForm(surface: DenWebSurface): Promise<void> {
  await fill(surface, '[data-testid="litellm-base-url"]', "https://litellm.acme.dev", { timeoutMs: 60_000 });
  await clickButton(surface, "Company SSO sign-in", { timeoutMs: 60_000 });
  await fill(surface, '[data-testid="litellm-oidc-issuer"]', "https://acme.okta.com/oauth2/default");
  await fill(surface, '[data-testid="litellm-oidc-client-id"]', ACME_IDP_CLIENT_ID);
  await fill(surface, '[data-testid="litellm-oidc-client-secret"]', ACME_IDP_CLIENT_SECRET);
  await fill(surface, '[data-testid="litellm-oidc-scope"]', ACME_IDP_SCOPE);
  await fill(surface, '[data-testid="litellm-oidc-models"]', ACME_IDP_MODELS.join("\n"));
  // Filling scrolls each field into view; frame the page from its heading.
  await inPage(surface, () => {
    for (const element of [document.scrollingElement, ...document.querySelectorAll("*")]) {
      if (element && element.scrollTop > 0) element.scrollTop = 0;
    }
  }, null);
}

/** Scrolls the setup checklist into view so the gate sees it; CHECKLIST_CLIP crops the shot to it. */
async function frameSetupChecklist(surface: DenWebSurface): Promise<void> {
  const framed = await inPage(surface, () => {
    const checklist = document.querySelector<HTMLElement>('[data-testid="litellm-oidc-setup"]');
    if (!checklist) return false;
    checklist.style.scrollMarginTop = "24px";
    checklist.scrollIntoView({ block: "start" });
    return true;
  }, null);
  if (!framed) throw new Error("The company SSO setup checklist is not on the page.");
}

async function continueToCompanySso(surface: DenWebSurface): Promise<void> {
  await clickButton(surface, "Continue to Company SSO", { timeoutMs: 60_000 });
}

export const denLiteLlmCompanySsoForm = shot("den-litellm-company-sso-form", {
  use: browser,
  at: "/dashboard/ai-gateway/providers/new?provider=litellm",
  steps: [fillCompanySsoForm],
  expect: ["Add LiteLLM", "Company SSO sign-in", "Issuer URL", "API scope", "Save this provider to get its redirect URI"],
  never: ["Could not", "not part of your deployment", "Checking workspace access"],
  viewport: { width: 1440, height: 1300, deviceScaleFactor: 2 },
  out: "packages/docs/images/ai-gateway-litellm-company-sso/openwork-add-litellm.png",
});

export const denLiteLlmCompanySsoSetupNew = shot("den-litellm-company-sso-setup-new", {
  use: providerPageAfter(null),
  at: (surface) => surface.providerPath,
  frame: frameSetupChecklist,
  clip: CHECKLIST_CLIP,
  expect: ["Setup", "steps done.", "Add the redirect URI to your app", "Copy redirect URI", "The first sign-in checks it."],
  never: ["needs a fix", "Could not"],
  viewport: CHECKLIST,
  out: "packages/docs/images/ai-gateway-litellm-company-sso/openwork-setup-new.png",
});

export const memberLiteLlmCompanySsoContinue = shot("member-litellm-company-sso-continue", {
  use: connectPage({ kind: "approve" }),
  at: (surface) => surface.connectPath,
  expect: ["Continue to Company SSO"],
  viewport: MEMBER_PAGE,
  out: "packages/docs/images/ai-gateway-litellm-company-sso/openwork-continue-to-sso.png",
});

export const memberLiteLlmCompanySsoRetry = shot("member-litellm-company-sso-retry", {
  use: connectPage({ kind: "error", error: "temporarily_unavailable" }),
  at: (surface) => surface.connectPath,
  steps: [continueToCompanySso],
  expect: ["Connection failed", "is having trouble right now", "Return to OpenWork to try connecting again"],
  viewport: MEMBER_PAGE,
  out: "packages/docs/images/ai-gateway-litellm-company-sso/openwork-sign-in-try-again.png",
});

export const memberLiteLlmCompanySsoAdminFix = shot("member-litellm-company-sso-admin-fix", {
  use: connectPage({ kind: "error", error: "unauthorized_client" }),
  at: (surface) => surface.connectPath,
  steps: [continueToCompanySso],
  expect: ["Connection failed", "does not allow this app to sign you in", "Trying again won't help until your admin changes a setting"],
  viewport: MEMBER_PAGE,
  out: "packages/docs/images/ai-gateway-litellm-company-sso/openwork-sign-in-admin-must-fix.png",
});

export const denLiteLlmCompanySsoSetupFix = shot("den-litellm-company-sso-setup-fix", {
  use: providerPageAfter({ kind: "error", error: "unauthorized_client" }),
  at: (surface) => surface.providerPath,
  frame: frameSetupChecklist,
  clip: CHECKLIST_CLIP,
  expect: ["1 step needs a fix.", "Client ID and secret", "does not allow this app to sign people in", "Alex Rivera tried"],
  viewport: CHECKLIST,
  out: "packages/docs/images/ai-gateway-litellm-company-sso/openwork-setup-needs-fix.png",
});

export const memberLiteLlmCompanySsoConnected = shot("member-litellm-company-sso-connected", {
  use: connectPage({ kind: "approve" }),
  at: (surface) => surface.connectPath,
  steps: [continueToCompanySso],
  expect: ["You're connected", "is connected to OpenWork"],
  viewport: MEMBER_PAGE,
  out: "packages/docs/images/ai-gateway-litellm-company-sso/openwork-connected.png",
});

export const denLiteLlmCompanySsoSetupVerified = shot("den-litellm-company-sso-setup-verified", {
  use: providerPageAfter({ kind: "approve" }),
  at: (surface) => surface.providerPath,
  frame: frameSetupChecklist,
  clip: CHECKLIST_CLIP,
  expect: ["Company SSO sign-in works.", "LiteLLM trusts this issuer", "1 person signed in."],
  never: ["needs a fix"],
  viewport: CHECKLIST,
  out: "packages/docs/images/ai-gateway-litellm-company-sso/openwork-setup-works.png",
});
