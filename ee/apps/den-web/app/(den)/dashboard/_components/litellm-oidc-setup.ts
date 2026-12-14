import { gatewayLiteLlmSignInFailure, type GatewayLiteLlmSetupStep, type GatewayLiteLlmSignInCheck } from "@openwork/types/den/gateway-litellm-sign-in";
import type { SetupCheckStatus } from "./setup-checks";

export type LiteLlmOidcSetupInput = {
  issuer: string;
  callbackUrl: string | null;
  clientIdSaved: boolean;
  secretSaved: boolean;
  scope: string;
  modelCount: number;
  hasAccess: boolean;
  signedInCount: number;
  check: GatewayLiteLlmSignInCheck | null;
  timeZone?: string;
};

export type LiteLlmOidcSetupStepId = GatewayLiteLlmSetupStep;

export type LiteLlmOidcSetupStep = {
  id: LiteLlmOidcSetupStepId;
  title: string;
  description: string;
  status: SetupCheckStatus;
  offers: Array<"copy-redirect-uri">;
};

type SignInCheck = Pick<GatewayLiteLlmSignInCheck, "outcome" | "step" | "code">;

export type LiteLlmOidcFailure = { step: LiteLlmOidcSetupStepId; message: string; fix: boolean };

export function liteLlmOidcFailure(check: Pick<SignInCheck, "outcome" | "code">): LiteLlmOidcFailure | null {
  const failure = gatewayLiteLlmSignInFailure(check);
  return failure ? { ...failure, message: failureMessage(check) } : null;
}

function failureMessage(check: Pick<SignInCheck, "outcome" | "code">): string {
  if (check.outcome === "missing_models") {
    return "LiteLLM accepted the sign-in but did not list some of the models added here. Check the model names, and the person's user or team models in LiteLLM.";
  }
  if (check.outcome === "litellm_rejected") {
    switch (check.code) {
      case "jwt_mismatch": return "LiteLLM rejected the token. Set LiteLLM's JWT issuer, audience and JWT_PUBLIC_KEY_URL to match this issuer.";
      case "user_not_found": return "LiteLLM does not know this person. Add the user in LiteLLM, or turn on user_id_upsert.";
      case "model_denied": return "LiteLLM refused this person access. Check their user or team permissions in LiteLLM.";
      case "budget_exceeded": return "LiteLLM blocked this person because their budget is used up. Check their user or team budget in LiteLLM.";
      default: return "LiteLLM rejected the token. Check LiteLLM's JWT settings: issuer, audience and user mapping.";
    }
  }
  if (check.outcome === "connected") {
    if (check.code === "litellm_invalid_url") return "The person signed in, but the LiteLLM proxy address is not valid, so OpenWork could not check the token.";
    if (check.code === "litellm_bad_response") return "The person signed in, but LiteLLM gave an answer OpenWork could not read, so the check did not finish.";
    return "The person signed in, but OpenWork could not reach LiteLLM to check the token. Check that the proxy is up.";
  }
  switch (check.code) {
    case "oauth_issuer_mismatch": return "The issuer's sign-in settings name a different issuer. Use the exact issuer URL of the authorization server.";
    case "oauth_provider_unavailable": return "OpenWork could not reach the issuer. The person can try again. If it keeps happening, check that the issuer is up and reachable from the internet.";
    case "oauth_identity_invalid": return "OpenWork could not verify who signed in, often because the sign-in was started in another tab. The person can try again. If it keeps happening, check that the issuer is the authorization server the app uses.";
    case "idp_invalid_request":
    case "idp_unsupported_response_type":
    case "idp_invalid_client":
    case "idp_unauthorized_client": return "The identity provider does not allow this app to sign people in. Check the client ID, and that the app allows the authorization code and refresh token grants.";
    case "oauth_invalid_client": return "The identity provider rejected the client ID or secret. Paste a current client secret and save.";
    case "idp_invalid_scope": return "The identity provider refused the API scope. Add the scope to the authorization server, and allow it in an access policy rule for this app.";
    case "oauth_token_response_invalid": return "The identity provider's tokens did not include the API scope or an ID token. Allow the scope and openid in an access policy rule for this app.";
    case "oauth_token_exchange_failed": return "The identity provider refused to issue tokens. Check that the app allows the authorization code and refresh token grants, and that an access policy rule allows them.";
    case "oauth_access_token_not_jwt": return "The identity provider issued an access token LiteLLM cannot check. Use a custom authorization server that issues signed (JWT) access tokens.";
    case "idp_access_denied": return "The identity provider did not let the person in. Assign them to the app, and check that an access policy rule allows this app.";
    case "oauth_refresh_token_required": return "The identity provider did not return a refresh token. Allow the refresh token grant on the app and in the access policy rule, and allow offline_access.";
    case "idp_server_error":
    case "idp_temporarily_unavailable":
    case "oauth_token_endpoint_unreachable":
    case "oauth_token_endpoint_unavailable":
    case "oauth_identity_unavailable": return "The identity provider was having trouble. The person can try again.";
    case "idp_login_required":
    case "idp_consent_required":
    case "idp_interaction_required":
    case "idp_no_code":
    case "oauth_invalid_grant": return "The person did not finish signing in. They can try again.";
    case "access_changed": return "The person's access changed while they were signing in. They can try again.";
    default: return "Sign-in did not finish. The person can try again. If it keeps failing, check the identity provider's system log.";
  }
}

type Reach = 0 | 1 | 2 | 3;
const CALLBACK: Reach = 1;
const TOKENS: Reach = 2;
const VERIFIED: Reach = 3;

function reach(check: SignInCheck | null): Reach {
  if (!check) return 0;
  if (check.outcome === "verified") return VERIFIED;
  if (check.outcome !== "failed") return TOKENS;
  if (check.step === "identity" || check.code === "access_changed") return TOKENS;
  if (check.step === "token_exchange") return CALLBACK;
  if (check.step === "identity_provider" && check.code?.startsWith("idp_")) return CALLBACK;
  return 0;
}

function formatWhen(at: string, timeZone: string | undefined) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone }).format(date);
}

function attempt(check: GatewayLiteLlmSignInCheck, verb: "tried" | "signed in", timeZone: string | undefined) {
  const when = formatWhen(check.at, timeZone);
  const who = check.memberName ?? "Someone";
  return when ? `${who} ${verb} on ${when}.` : `${who} ${verb}.`;
}

export function liteLlmOidcSetupSteps(input: LiteLlmOidcSetupInput): LiteLlmOidcSetupStep[] {
  const { check } = input;
  const failure = check ? liteLlmOidcFailure(check) : null;
  const reached = reach(check);
  const failedHere = (id: LiteLlmOidcSetupStepId) => failure?.fix === true && failure.step === id;
  const failedDescription = check && failure ? `${failure.message} ${attempt(check, "tried", input.timeZone)}` : "";
  const clientProven = reached >= TOKENS || (check?.step === "token_exchange" && failure !== null && failure.step !== "client" && failure.step !== "people");
  const NOT_CHECKED = input.signedInCount > 0 ? "Not checked yet. The next sign-in checks it." : "Not checked yet. The first sign-in checks it.";
  const models = `${input.modelCount} ${input.modelCount === 1 ? "model" : "models"}`;

  const issuer: LiteLlmOidcSetupStep = !input.issuer
    ? { id: "issuer", title: "Add the issuer", description: "Not saved yet.", status: "current", offers: [] }
    : failedHere("issuer")
    ? { id: "issuer", title: "Issuer", description: failedDescription, status: "failed", offers: [] }
    : { id: "issuer", title: "Issuer found", description: "OpenWork read its sign-in settings when you saved.", status: "done", offers: [] };

  const redirect: LiteLlmOidcSetupStep = reached >= CALLBACK
    ? { id: "redirect-uri", title: "Redirect URI added", description: "Your identity provider sent someone back to OpenWork.", status: "done", offers: [] }
    : input.callbackUrl === null
    ? { id: "redirect-uri", title: "Add the redirect URI to your app", description: "This OpenWork has no public API address for sign-in to return to. Whoever runs OpenWork can set one.", status: "blocked", offers: [] }
    : { id: "redirect-uri", title: "Add the redirect URI to your app", description: `Add it as a sign-in redirect URI. If people see an error page from your identity provider, this is usually why. ${NOT_CHECKED}`, status: "current", offers: ["copy-redirect-uri"] };

  const client: LiteLlmOidcSetupStep = !input.clientIdSaved || !input.secretSaved
    ? { id: "client", title: "Add the client ID and secret", description: input.clientIdSaved ? "The client secret is missing." : "Not saved yet.", status: "current", offers: [] }
    : failedHere("client")
    ? { id: "client", title: "Client ID and secret", description: failedDescription, status: "failed", offers: [] }
    : clientProven
    ? { id: "client", title: "Client ID and secret work", description: "The identity provider accepted them.", status: "done", offers: [] }
    : { id: "client", title: "Client ID and secret saved", description: NOT_CHECKED, status: "done", offers: [] };

  const scope: LiteLlmOidcSetupStep = !input.scope
    ? { id: "scope", title: "Add the API scope", description: "Not saved yet.", status: "current", offers: [] }
    : failedHere("scope")
    ? { id: "scope", title: "Allow the scope in an access policy", description: failedDescription, status: "failed", offers: [] }
    : reached >= TOKENS
    ? { id: "scope", title: "Scope allowed", description: `The identity provider issued a token for ${input.scope}.`, status: "done", offers: [] }
    : { id: "scope", title: "Allow the scope in an access policy", description: `Allow ${input.scope} and the refresh token grant in an access policy rule for this app. ${NOT_CHECKED}`, status: "current", offers: [] };

  const access: LiteLlmOidcSetupStep = input.modelCount === 0
    ? { id: "access", title: "Add models and choose who can use them", description: "No models yet. Add model names below.", status: "current", offers: [] }
    : !input.hasAccess
    ? { id: "access", title: "Choose who can use these models", description: `${models} added. Nobody has access yet.`, status: "current", offers: [] }
    : { id: "access", title: "Models and access", description: `${models} added.`, status: "done", offers: [] };

  const litellmRetry = failure && !failure.fix && failure.step === "litellm" && check ? `${failure.message} ${attempt(check, "tried", input.timeZone)}` : null;
  const litellm: LiteLlmOidcSetupStep = reached === VERIFIED
    ? { id: "litellm", title: "LiteLLM trusts this issuer", description: "LiteLLM accepted a sign-in token and listed the models.", status: "done", offers: [] }
    : failedHere("litellm")
    ? { id: "litellm", title: "Set LiteLLM to trust this issuer", description: failedDescription, status: "failed", offers: [] }
    : { id: "litellm", title: "Set LiteLLM to trust this issuer", description: litellmRetry ?? `Set LiteLLM's JWT issuer, audience and JWT_PUBLIC_KEY_URL. ${NOT_CHECKED}`, status: "current", offers: [] };

  const count = input.signedInCount;
  const signedIn = `${count} ${count === 1 ? "person" : "people"} signed in.`;
  const lastTry = check && failure && !failure.fix && failure.step === "people" ? ` Last try: ${failure.message} ${attempt(check, "tried", input.timeZone)}` : "";
  const people: LiteLlmOidcSetupStep = count > 0
    ? { id: "people", title: "People sign in", description: check?.outcome === "verified" ? `${signedIn} ${attempt(check, "signed in", input.timeZone)}` : `${signedIn}${lastTry}`, status: "done", offers: [] }
    : !input.hasAccess
    ? { id: "people", title: "People sign in", description: "Waits for access above.", status: "waiting", offers: [] }
    : failure?.fix
    ? { id: "people", title: "People sign in", description: "Nobody is signed in yet. Fix the step marked above, then ask them to sign in again.", status: "waiting", offers: [] }
    : { id: "people", title: "People sign in", description: lastTry ? lastTry.trim() : "Ask someone with access to sign in with company SSO in OpenWork. The result shows here.", status: "current", offers: [] };

  return [issuer, redirect, client, scope, access, litellm, people];
}

export function liteLlmOidcSetupSummary(steps: readonly LiteLlmOidcSetupStep[]): string {
  const failed = steps.filter((step) => step.status === "failed").length;
  if (failed > 0) return failed === 1 ? "1 step needs a fix." : `${failed} steps need a fix.`;
  const done = steps.filter((step) => step.status === "done").length;
  if (done === steps.length) return "Company SSO sign-in works.";
  return `${done} of ${steps.length} steps done.`;
}
