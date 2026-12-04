import { expect, test } from "bun:test";
import { extractOAuthRedirectCode } from "../src/react-app/domains/connections/provider-auth/oauth-redirect-code";

const authorizationUrl = new URL("https://auth.example/authorize");
authorizationUrl.searchParams.set("redirect_uri", "https://openwork.example/callback");
authorizationUrl.searchParams.set("state", "state-123");

test("extracts the code from the matching OAuth redirect URL", () => {
  expect(extractOAuthRedirectCode(
    authorizationUrl.toString(),
    "https://openwork.example/callback?code=auth-code&state=state-123",
  )).toEqual({ ok: true, code: "auth-code" });
});

test("rejects a redirect URL for another callback or state", () => {
  expect(extractOAuthRedirectCode(
    authorizationUrl.toString(),
    "https://attacker.example/callback?code=auth-code&state=state-123",
  ).ok).toBe(false);
  expect(extractOAuthRedirectCode(
    authorizationUrl.toString(),
    "https://openwork.example/callback?code=auth-code&state=wrong",
  ).ok).toBe(false);
});

test("rejects an invalid or code-less redirect URL", () => {
  expect(extractOAuthRedirectCode(authorizationUrl.toString(), "not a URL").ok).toBe(false);
  expect(extractOAuthRedirectCode(
    authorizationUrl.toString(),
    "https://openwork.example/callback?state=state-123",
  ).ok).toBe(false);
});
