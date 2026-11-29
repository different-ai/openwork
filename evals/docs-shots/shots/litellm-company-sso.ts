import { clickButton, denFetch, fill } from "@openwork/behaviors";
import { provider } from "../ctx.ts";
import { inPage } from "../inpage.ts";
import { org } from "../seed.ts";
import { denWeb } from "../surfaces.ts";
import type { DenWebSurface } from "../surfaces.ts";
import { shot } from "./shot.ts";

/**
 * "Sign in to LiteLLM with your company SSO" docs (private alpha): the Add
 * LiteLLM form with Company SSO sign-in chosen and an Okta issuer filled in.
 */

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

const browser = provider(async (ctx): Promise<DenWebSurface> => {
  await ctx.use(companySsoOrg);
  return ctx.use(denWeb({ org, as: "admin" }));
});

async function fillCompanySsoForm(surface: DenWebSurface): Promise<void> {
  await fill(surface, '[data-testid="litellm-base-url"]', "https://litellm.acme.dev", { timeoutMs: 60_000 });
  await clickButton(surface, "Company SSO sign-in", { timeoutMs: 60_000 });
  await fill(surface, '[data-testid="litellm-oidc-issuer"]', "https://acme.okta.com/oauth2/default");
  await fill(surface, '[data-testid="litellm-oidc-client-id"]', "0oa8acmedocsclient");
  await fill(surface, '[data-testid="litellm-oidc-client-secret"]', "docs-shots-client-secret");
  await fill(surface, '[data-testid="litellm-oidc-scope"]', "litellm.access");
  await fill(surface, '[data-testid="litellm-oidc-models"]', "gpt-5.2\nclaude-sonnet-4-5");
  // Filling scrolls each field into view; frame the page from its heading.
  await inPage(surface, () => {
    for (const element of [document.scrollingElement, ...document.querySelectorAll("*")]) {
      if (element && element.scrollTop > 0) element.scrollTop = 0;
    }
  }, null);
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
