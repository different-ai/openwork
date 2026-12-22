import { describe, expect, test } from "bun:test";
import {
  resolveDenSigninRedirect,
  shouldRenderPreparedRedirect,
  type DenSigninRouteInput,
} from "../src/react-app/shell/den-signin-routing";
import { resolveOrgOnboardingExit } from "../src/react-app/domains/cloud/org-onboarding-selection";

const base: DenSigninRouteInput = {
  authChecking: false,
  isSignedIn: false,
  requireSignin: false,
  hasPreparedBootstrap: false,
  onSignin: false,
  onOnboarding: false,
  orgSelectionPending: false,
};

function route(overrides: Partial<DenSigninRouteInput>) {
  return resolveDenSigninRedirect({ ...base, ...overrides });
}

describe("den sign-in gate routing", () => {
  test("waits for the first auth check", () => {
    expect(route({ authChecking: true, requireSignin: true })).toBeNull();
  });

  test("forced sign-in keeps /signin reachable for an unprepared, signed-out Enterprise Desktop", () => {
    expect(route({ requireSignin: true })).toBe("/signin");
    expect(route({ requireSignin: true, onOnboarding: true })).toBe("/signin");
    expect(route({ requireSignin: true, onSignin: true })).toBeNull();
    expect(shouldRenderPreparedRedirect({ ...base, requireSignin: true, onSignin: true })).toBe(false);
  });

  test("forced sign-in shows a prepared, signed-out desktop its Setup complete page", () => {
    const prepared = { requireSignin: true, hasPreparedBootstrap: true };
    expect(route(prepared)).toBe("/onboarding");
    expect(route({ ...prepared, onOnboarding: true })).toBeNull();
    expect(shouldRenderPreparedRedirect({ ...base, ...prepared })).toBe(true);
  });

  test("a prepared desktop can still choose to sign in with an existing account", () => {
    expect(route({ requireSignin: true, hasPreparedBootstrap: true, onSignin: true })).toBeNull();
    expect(route({ hasPreparedBootstrap: true, onSignin: true })).toBeNull();
    expect(shouldRenderPreparedRedirect({ ...base, requireSignin: true, hasPreparedBootstrap: true, onSignin: true })).toBe(false);
  });

  test("a signed-in user leaves /signin for their signed-in home", () => {
    expect(route({ requireSignin: true, isSignedIn: true, onSignin: true })).toBe("signed-in-home");
    expect(route({ requireSignin: true, isSignedIn: true, hasPreparedBootstrap: true })).toBeNull();
    expect(route({ isSignedIn: true, onSignin: true })).toBe("/session");
  });

  const pendingEnterprise = {
    requireSignin: true, isSignedIn: true, orgSelectionPending: true, hasActiveOrg: false,
  };

  test("forced sign-in routes newly signed-in users without an org to onboarding", () => {
    expect(route(pendingEnterprise)).toBe("/onboarding");
    expect(route({ ...pendingEnterprise, onOnboarding: true })).toBeNull();
    expect(route({ ...pendingEnterprise, onSignin: true })).toBe("signed-in-home");
  });

  test("forced sign-in does not hijack routes while switching from an active organization", () => {
    expect(route({ ...pendingEnterprise, hasActiveOrg: true })).toBeNull();
  });

  test("an empty organization list exits without reentering onboarding once pending selection is cleared", () => {
    expect(resolveOrgOnboardingExit({
      hasToken: true, hasPreparedBootstrap: false, authStatus: "signed_in", fetchedEmptyOrgList: true,
    })).toBe("no-organizations");
    expect(route({ ...pendingEnterprise, orgSelectionPending: false })).toBeNull();
  });

  test("onboarding waits if credentials are withheld while auth still retains the session", () => {
    const input = { hasToken: false, hasPreparedBootstrap: false, fetchedEmptyOrgList: false };
    expect(resolveOrgOnboardingExit({ ...input, authStatus: "signed_in" })).toBeNull();
    expect(resolveOrgOnboardingExit({ ...input, authStatus: "unavailable" })).toBeNull();
    expect(resolveOrgOnboardingExit({ ...input, authStatus: "checking" })).toBeNull();
    expect(route({ ...pendingEnterprise, onOnboarding: true })).toBeNull();
    expect(resolveOrgOnboardingExit({ ...input, authStatus: "signed_out" })).toBe("signed-out");
    expect(resolveOrgOnboardingExit({ ...input, hasPreparedBootstrap: true, authStatus: "signed_out" })).toBeNull();
  });

  test("optional sign-in keeps the existing routing", () => {
    expect(route({ onSignin: true })).toBe("/session");
    expect(route({ hasPreparedBootstrap: true })).toBe("/onboarding");
    expect(route({ onOnboarding: true })).toBe("/session");
    expect(route({ isSignedIn: true, orgSelectionPending: true })).toBe("/onboarding");
    expect(route({ isSignedIn: true })).toBeNull();
  });
});
