export type OAuthRedirectCodeResult =
  | { ok: true; code: string }
  | { ok: false; error: string };

const MISMATCH = "That address does not match this sign-in. Copy the full address shown in your browser after approval and try again.";

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function extractOAuthRedirectCode(authorizationUrl: string, pastedUrl: string): OAuthRedirectCodeResult {
  const trimmed = pastedUrl.trim();
  if (!trimmed) return { ok: false, error: "Redirect URL is required." };

  const pasted = parseUrl(trimmed);
  const authorization = parseUrl(authorizationUrl);
  const expectedCallback = authorization?.searchParams.get("redirect_uri");
  const expected = expectedCallback ? parseUrl(expectedCallback) : null;
  if (!pasted || !authorization || !expected) {
    return { ok: false, error: "Paste the full address from your browser's address bar." };
  }

  if (pasted.origin !== expected.origin || pasted.pathname !== expected.pathname) {
    return { ok: false, error: MISMATCH };
  }

  const expectedState = authorization.searchParams.get("state");
  if (expectedState && pasted.searchParams.get("state") !== expectedState) {
    return { ok: false, error: MISMATCH };
  }

  const code = pasted.searchParams.get("code")?.trim() ?? "";
  if (!code) {
    return { ok: false, error: "The pasted address has no authorization code. Copy the full address from your browser and try again." };
  }
  return { ok: true, code };
}
