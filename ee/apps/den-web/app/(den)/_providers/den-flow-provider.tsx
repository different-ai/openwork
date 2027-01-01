"use client";

import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SETUP_CONTINUATION_KEY, parseSetupContinuation, type SetupContinuation } from "../_lib/setup-continuation";
import {
  AUTH_TOKEN_STORAGE_KEY,
  DEFAULT_AUTH_NAME,
  PENDING_SOCIAL_SIGNUP_STORAGE_KEY,
  type AuthMode,
  type AuthUser,
  type SocialAuthProvider,
  authAnalyticsEnabled,
  getAuthInfoForMode,
  getEmailDomain,
  getErrorMessage,
  getSocialCallbackUrl,
  getSocialProviderLabel,
  getToken,
  getUser,
  identifyPosthogUser,
  normalizeAuthIntentParam,
  normalizeAuthModeParam,
  PENDING_AUTH_INTENT_STORAGE_KEY,
  requestJson,
  resetPosthogUser,
  trackPosthogEvent
} from "../_lib/den-flow";
import {
  AUTH_ENDPOINTS, authFailure, classifySocialCallbackFailure, clearSocialAttempt, createAuthAttemptTracker, createLoginLookup, createPrimaryAuthCatch,
  readSocialAttempt, rememberSocialAttempt, requestAuthAttempt, type AuthAttempt, type AuthMethod, type AuthSubmission,
} from "../_lib/auth-attempt";
import { EMPTY_RUNTIME_CONFIG, getRuntimeConfig, resetRuntimeConfig, type DenWebRuntimeConfig } from "../_lib/runtime-config";
import { resolveMemberReturnTo, type MemberAuthCheckStatus } from "../_lib/member-auth-routing";
import {
  getDesktopHandoffGrant,
  getDesktopHandoffOpenworkUrl,
  rememberDesktopHandoffGrant,
} from "../_lib/desktop-handoff";
import {
  PENDING_ORG_INVITATION_STORAGE_KEY,
  PENDING_WORKSPACE_CLAIM_STORAGE_KEY,
  getInferenceRoute,
  getJoinOrgRoute,
  getOrgDashboardRoute,
  getWorkspaceClaimRoute,
  parseOrgContextPayload,
  parseOrgListPayload,
} from "../_lib/den-org";
import { consumeOrgSelectionRequest, requestOrgSelectionOnNextLoad } from "../_lib/org-selection";
import { restoreRememberedOrganization } from "../_lib/org-memory";
import { ORG_SCOPE_HEADER } from "../_lib/org-scope";
import { workbotAuthReturnTo } from "../dashboard/_lib/workbot-team-link";

type AuthNavigationResult = "dashboard" | "join-org" | null;
type PrimaryAuthCatch = ReturnType<typeof createPrimaryAuthCatch>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isSignupPasswordFeedback(payload: unknown) {
  return isRecord(payload)
    && (payload.error === "password_too_short" || payload.error === "password_too_weak" || payload.error === "password_compromised");
}

function readStringArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
}

function getSignupPasswordFeedback(payload: unknown, fallback: string) {
  if (!isRecord(payload)) {
    return [fallback];
  }

  const feedback = isRecord(payload.feedback) ? payload.feedback : null;
  const messages = [
    typeof feedback?.warning === "string" ? feedback.warning.trim() : "",
    ...readStringArray(feedback?.suggestions).map((suggestion) => suggestion.trim()),
  ].filter((message) => message.length > 0);

  return messages.length > 0 ? messages : [fallback];
}

type DenFlowContextValue = {
  authMode: AuthMode;
  setAuthMode: (mode: AuthMode) => void;
  email: string;
  setEmail: (value: string) => void;
  authName: string;
  setAuthName: (value: string) => void;
  password: string;
  setPassword: (value: string) => void;
  verificationCode: string;
  setVerificationCode: (value: string) => void;
  verificationRequired: boolean;
  authBusy: boolean;
  authInfo: string;
  authError: string | null;
  signupPasswordFeedback: string[];
  user: AuthUser | null;
  sessionHydrated: boolean;
  memberAuthCheckStatus: MemberAuthCheckStatus;
  memberAuthCheckError: string | null;
  retryMemberAuthCheck: () => void;
  desktopAuthRequested: boolean;
  desktopAuthScheme: string;
  setupPending: boolean;
  setupOrganizationId: string | null;
  continueSetup: (organizationId: string | null, route: string) => void;
  completeSetup: (organizationId: string) => Promise<boolean>;
  webAuthRequested: boolean;
  webSignInStep: "choose" | "returning" | "retry" | null;
  continueWebSignIn: () => void;
  webAuthConfirmation: { host: string; organizationName: string } | null;
  confirmWebAuthHandoff: () => void;
  cancelWebAuthHandoff: () => void;
  desktopRedirectUrl: string | null;
  desktopRedirectBusy: boolean;
  retryDesktopAuthHandoff: () => void;
  showAuthFeedback: boolean;
  submitAuth: (event: FormEvent<HTMLFormElement>) => Promise<AuthNavigationResult>;
  submitVerificationCode: (event: FormEvent<HTMLFormElement>) => Promise<AuthNavigationResult>;
  resendVerificationCode: () => Promise<void>;
  trackAuthFormShown: (mode: AuthMode) => void;
  requestLoginOptions: (path: string, mode: AuthMode) => ReturnType<typeof requestJson>;
  cancelVerification: () => void;
  beginSocialAuth: (provider: SocialAuthProvider, options?: { loginHint: string }) => Promise<void>;
  signOut: () => Promise<void>;
  revalidateSession: () => Promise<AuthUser | null>;
  updateUserProfile: (input: { firstName: string; lastName: string }) => Promise<AuthUser>;
  resolveUserLandingRoute: () => Promise<string | null>;
  runtimeConfig: DenWebRuntimeConfig;
  runtimeConfigLoaded: boolean;
};

const DenFlowContext = createContext<DenFlowContextValue | null>(null);

function isEmailNotVerifiedError(payload: unknown) {
  return typeof payload === "object" && payload !== null && "code" in payload && payload.code === "EMAIL_NOT_VERIFIED";
}

function signUpReturnedVerifiedUser(payload: unknown) {
  if (typeof payload !== "object" || payload === null || !("user" in payload)) return false;
  const user = payload.user;
  return typeof user === "object" && user !== null && "emailVerified" in user && user.emailVerified === true;
}

function getPendingOrgInvitationId() {
  if (typeof window === "undefined") {
    return null;
  }

  const invitationId = window.sessionStorage.getItem(PENDING_ORG_INVITATION_STORAGE_KEY)?.trim() ?? "";
  return invitationId || null;
}

function getPendingWorkspaceClaimToken() {
  if (typeof window === "undefined") {
    return null;
  }

  const token = window.sessionStorage.getItem(PENDING_WORKSPACE_CLAIM_STORAGE_KEY)?.trim() ?? "";
  return token || null;
}

function pendingMembershipRoute() {
  const claim = getPendingWorkspaceClaimToken();
  if (claim) return getWorkspaceClaimRoute(claim);
  const invitation = getPendingOrgInvitationId();
  return invitation ? getJoinOrgRoute(invitation) : null;
}

function getPendingAuthIntent() {
  if (typeof window === "undefined") {
    return null;
  }

  return normalizeAuthIntentParam(window.sessionStorage.getItem(PENDING_AUTH_INTENT_STORAGE_KEY));
}

function clearPendingAuthIntent() {
  if (typeof window === "undefined") return;
  window.sessionStorage.removeItem(PENDING_AUTH_INTENT_STORAGE_KEY);
}

type SessionRequest = ReturnType<typeof requestJson>;
type EarlySessionRequest = { token: string | null; epoch: number; request: SessionRequest };

function requestSession(authToken: string | null): SessionRequest {
  const headers = new Headers();
  if (authToken) {
    headers.set("Authorization", `Bearer ${authToken}`);
  }
  return requestJson("/v1/me", { method: "GET", headers }, 12000);
}

export function DenFlowProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [continuation, setContinuation] = useState<SetupContinuation | null>(null);
  const continuationRef = useRef<SetupContinuation | null>(null);
  const handoffBusyRef = useRef(false);
  const sessionEpochRef = useRef(0);
  const earlySessionRequestRef = useRef<EarlySessionRequest | null>(null);
  const landingGenerationRef = useRef(0);
  const [authMode, setAuthModeState] = useState<AuthMode>("sign-up");
  const [email, setEmail] = useState("");
  const [authName, setAuthName] = useState("");
  const [password, setPasswordState] = useState("");
  const [verificationCode, setVerificationCode] = useState("");
  const [verificationRequired, setVerificationRequired] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authInfo, setAuthInfo] = useState(getAuthInfoForMode("sign-up"));
  const [authError, setAuthError] = useState<string | null>(null);
  const [signupPasswordFeedback, setSignupPasswordFeedback] = useState<string[]>([]);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(() => {
    if (typeof window === "undefined") {
      return null;
    }

    const token = window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    if (!token || token.trim().length === 0) {
      return null;
    }

    return token;
  });
  const [hydratedSession, setHydratedSession] = useState<{ token: string | null } | null>(null);
  const sessionHydrated = hydratedSession !== null && hydratedSession.token === authToken;
  const [memberAuthCheckStatus, setMemberAuthCheckStatus] = useState<MemberAuthCheckStatus>("checking");
  const [memberAuthCheckError, setMemberAuthCheckError] = useState<string | null>(null);
  const [memberAuthCheckAttempt, setMemberAuthCheckAttempt] = useState(0);
  const desktopAuthScheme = continuation?.desktopScheme ?? "openwork";
  const setupPending = Boolean(user && continuation?.userId === user.id && continuation.setup);
  const [webAuthRequested, setWebAuthRequested] = useState(false);
  const [chooseWebAccount, setChooseWebAccount] = useState(false);
  const [webAuthReturnUrl, setWebAuthReturnUrl] = useState<string | null>(null);
  const [desktopRedirectBusy, setDesktopRedirectBusy] = useState(false);
  const [desktopRedirectUrl, setDesktopRedirectUrl] = useState<string | null>(null);
  const desktopAuthRequested = Boolean(continuation?.desktopScheme || desktopRedirectUrl);
  const [desktopRedirectAttempted, setDesktopRedirectAttempted] = useState(false);
  const [webAuthConfirmation, setWebAuthConfirmation] = useState<{ host: string; organizationName: string } | null>(null);
  const [webRedirectBusy, setWebRedirectBusy] = useState(false);
  const [webRedirectAttempted, setWebRedirectAttempted] = useState(false);
  const [runtimeConfig, setRuntimeConfig] = useState<DenWebRuntimeConfig>(EMPTY_RUNTIME_CONFIG);
  const [runtimeConfigLoaded, setRuntimeConfigLoaded] = useState(false);
  const isSingleOrgMode = runtimeConfigLoaded && runtimeConfig.orgMode === "single_org";

  const [authTelemetry] = useState(() => createAuthAttemptTracker(trackPosthogEvent));

  function attemptRequest(attempt: AuthAttempt, init: RequestInit, options?: {
    path?: string; timeout?: number; event?: AuthSubmission; primaryCatch?: PrimaryAuthCatch;
  }) {
    return requestAuthAttempt(authTelemetry, attempt, (headers) =>
      requestJson(options?.path ?? attempt.endpoint, { ...init, headers }, options?.timeout),
      options?.event, authAnalyticsEnabled(), options?.primaryCatch?.start(attempt));
  }

  const trackAuthFormShown = useCallback((mode: AuthMode) => {
    const pendingSocial = readSocialAttempt(window.sessionStorage);
    if (pendingSocial) authTelemetry.resume(pendingSocial);
    authTelemetry.formShown(mode);
  }, [authTelemetry]);

  const [lookup] = useState(() => createLoginLookup<Awaited<ReturnType<typeof requestJson>>>());
  const requestLoginOptions = useCallback((path: string, mode: AuthMode) => lookup(`${mode}:${path}`, () => {
    const attempt = authTelemetry.prepare(mode, "email", AUTH_ENDPOINTS.loginOptions);
    return requestAuthAttempt(authTelemetry, attempt, (headers) => requestJson(path, { method: "GET", headers }, 12000),
      undefined, authAnalyticsEnabled());
  }), [authTelemetry, lookup]);

  function persistContinuation(next: SetupContinuation | null) {
    continuationRef.current = next;
    setContinuation(next);
    if (next) window.sessionStorage.setItem(SETUP_CONTINUATION_KEY, JSON.stringify(next));
    else window.sessionStorage.removeItem(SETUP_CONTINUATION_KEY);
  }

  function continueSetup(organizationId: string | null, route: string) {
    if (!runtimeConfigLoaded || !sessionHydrated || !user || isSingleOrgMode) return;
    const current = continuationRef.current;
    persistContinuation({ userId: user.id, desktopScheme: current?.userId === user.id ? current.desktopScheme : null,
      setup: { organizationId, route }, at: Date.now() });
  }

  function setAuthMode(mode: AuthMode) {
    setAuthModeState(mode);
    setVerificationRequired(false);
    setVerificationCode("");
    setAuthInfo(getAuthInfoForMode(mode));
    setAuthError(null);
    setSignupPasswordFeedback([]);
  }

  function setPassword(value: string) {
    setPasswordState(value);
    setSignupPasswordFeedback([]);
  }

  function openVerificationStep(targetEmail: string, message?: string) {
    setVerificationRequired(true);
    setVerificationCode("");
    setAuthInfo(message ?? `Enter the 6-digit code we sent to ${targetEmail}.`);
    setAuthError(null);
    setSignupPasswordFeedback([]);
  }

  function cancelVerification() {
    setVerificationRequired(false);
    setVerificationCode("");
    setAuthInfo(getAuthInfoForMode(authMode));
    setAuthError(null);
    setSignupPasswordFeedback([]);
  }

  async function redirectToRequiredSso(trimmedEmail: string, mode: AuthMode, authMethod: AuthMethod, primaryCatch?: PrimaryAuthCatch) {
    const attempt = authTelemetry.prepare(mode, authMethod, AUTH_ENDPOINTS.ssoResolve);
    const { response, payload } = await attemptRequest(attempt, { method: "GET" }, {
      path: `/api/auth/sso-resolve?email=${encodeURIComponent(trimmedEmail)}`, timeout: 12000, primaryCatch,
    });

    if (!response.ok) {
      throw new Error(getErrorMessage(payload, response.status === 403 ? "We could not verify this sign-in attempt. Please refresh and try again." : `Could not resolve workspace SSO (${response.status}).`));
    }

    const method = typeof (payload as { method?: unknown } | null)?.method === "string"
      ? (payload as { method: string }).method
      : "";
    if (method !== "sso") {
      return false;
    }

    const signInUrl = typeof (payload as { signInUrl?: unknown } | null)?.signInUrl === "string"
      ? (payload as { signInUrl: string }).signInUrl
      : "";
    if (!signInUrl) {
      authTelemetry.fail(attempt, authFailure("missing_redirect", response.status));
      return false;
    }

    try {
      const nextUrl = new URL(signInUrl, window.location.origin);
      nextUrl.searchParams.set("callbackURL", getSocialCallbackUrl());
      nextUrl.searchParams.set("loginHint", trimmedEmail);
      window.location.assign(nextUrl.toString());
      return true;
    } catch (error) {
      const failure = authFailure("invalid_response", response.status);
      if (primaryCatch) primaryCatch.setCaughtFailure(failure);
      else authTelemetry.fail(attempt, failure);
      throw error;
    }
  }

  async function finalizeEmailPasswordSignIn(
    nextMode: AuthMode,
    trimmedEmail: string,
    payloadOverride: unknown,
    attempt: AuthAttempt,
    primaryCatch?: PrimaryAuthCatch,
  ): Promise<AuthNavigationResult> {
    let payload = payloadOverride;

    if (payload === undefined || (!getToken(payload) && Boolean(password))) {
      const signInBody = {
        email: trimmedEmail,
        password,
      };

      attempt = authTelemetry.prepare(nextMode, "email", AUTH_ENDPOINTS.signIn);
      const signInResult = await attemptRequest(attempt, {
        method: "POST",
        body: JSON.stringify(signInBody)
      }, { primaryCatch });

      if (!signInResult.response.ok) {
        setAuthError(getErrorMessage(signInResult.payload, `Authentication failed with ${signInResult.response.status}.`));
        return null;
      }

      payload = signInResult.payload;
    }

    const token = getToken(payload);
    if (token) {
      setAuthToken(token);
    }

    let authenticatedUser: AuthUser | null = null;
    const payloadUser = token ? getUser(payload) : null;
    if (payloadUser) {
      authenticatedUser = payloadUser;
      setUser(payloadUser);
      setAuthInfo(`Signed in as ${payloadUser.email}.`);
    } else {
      const refreshed = await refreshSession(true);
      if (refreshed) {
        authenticatedUser = refreshed;
      } else if (getUser(payload)) {
        setAuthMode("sign-in");
        setAuthInfo(`Email verified. Sign in as ${trimmedEmail} to continue.`);
        return null;
      } else {
        setAuthInfo("Authentication succeeded, but session details are still syncing.");
      }
    }

    if (authenticatedUser) {
      setChooseWebAccount(false);
      identifyPosthogUser(authenticatedUser);
      const analyticsPayload = {
        ...attempt,
        email_domain: getEmailDomain(authenticatedUser.email)
      };

      if (nextMode === "sign-up") {
        trackPosthogEvent("den_signup_completed", analyticsPayload);
      } else {
        trackPosthogEvent("den_signin_completed", analyticsPayload);
      }
    }

    if (authenticatedUser && !webAuthRequested && pendingMembershipRoute()) {
      return "join-org";
    }

    if (desktopAuthRequested || webAuthRequested) {
      setAuthInfo("Signed in. Returning to OpenWork...");
      return null;
    }

    return "dashboard" as const;
  }

  async function resendVerificationCode() {
    if (!verificationRequired) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setAuthError("Enter your email before requesting a verification code.");
      return;
    }

    setAuthBusy(true);
    setAuthError(null);
    const attempt = authTelemetry.prepare(authMode, "email", AUTH_ENDPOINTS.resend);
    try {
      const { response, payload } = await attemptRequest(attempt, {
        method: "POST",
        body: JSON.stringify({
          email: trimmedEmail,
          type: "email-verification"
        })
      }, { event: "den_auth_verification_resend_submitted" });

      if (!response.ok) {
        setAuthError(getErrorMessage(payload, `Could not resend the code (${response.status}).`));
        return;
      }

      setAuthInfo(`We sent a fresh verification code to ${trimmedEmail}.`);
      trackPosthogEvent("den_signup_verification_sent", {
        ...attempt,
        email_domain: getEmailDomain(trimmedEmail),
      });
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not resend the verification code.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function submitVerificationCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!verificationRequired) return null;

    const trimmedEmail = email.trim();
    const otp = verificationCode.trim();
    if (!trimmedEmail || !/^\d{6}$/.test(otp)) {
      setAuthError("Enter the six-digit code from your email.");
      return null;
    }

    setAuthBusy(true);
    setAuthError(null);
    const attempt = authTelemetry.prepare(authMode, "email", AUTH_ENDPOINTS.verify);
    try {
      const { response, payload } = await attemptRequest(attempt, {
        method: "POST",
        body: JSON.stringify({
          email: trimmedEmail,
          otp,
        })
      }, { event: "den_auth_verification_submitted" });

      if (!response.ok) {
        setAuthError(getErrorMessage(payload, `Verification failed with ${response.status}.`));
        return null;
      }

      setVerificationRequired(false);
      setVerificationCode("");
      setAuthInfo(`Email verified for ${trimmedEmail}. Finishing sign-in...`);
      trackPosthogEvent("den_email_verified", {
        ...attempt,
        email_domain: getEmailDomain(trimmedEmail),
      });

      return await finalizeEmailPasswordSignIn(authMode, trimmedEmail, payload, attempt);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Verification failed.");
      return null;
    } finally {
      setAuthBusy(false);
    }
  }

  async function refreshSession(quiet = false, isCurrent = () => true, started: SessionRequest | null = null) {
    const epoch = sessionEpochRef.current;
    const { response, payload } = await (started ?? requestSession(authToken));
    if (!isCurrent() || epoch !== sessionEpochRef.current) return null;

    if (!response.ok) {
      if (response.status === 401) {
        setUser(null);
        if (authToken) {
          setAuthToken(null);
        }
        if (!quiet) {
          setAuthError("No active session found. Sign in first.");
        }
        return null;
      }
      throw new Error(getErrorMessage(payload, `Could not check your sign-in status (${response.status}).`));
    }

    const sessionUser = getUser(payload);
    if (!sessionUser) {
      throw new Error("Session response did not include a user.");
    }

    setUser(sessionUser);
    setAuthInfo(`Signed in as ${sessionUser.email}.`);
    return sessionUser;
  }

  async function loadOrgDirectory() {
    const headers = new Headers();
    if (authToken) {
      headers.set("Authorization", `Bearer ${authToken}`);
    }

    const { response, payload } = await requestJson("/v1/me/orgs", { method: "GET", headers, cache: "no-store" }, 12000);
    if (!response.ok) {
      throw new Error(getErrorMessage(payload, "Could not load your organizations. Refresh to try again."));
    }
    if (!isRecord(payload) || !Array.isArray(payload.orgs)) throw new Error("Organization lookup returned incomplete details.");
    const directory = parseOrgListPayload(payload);
    if (directory.orgs.length !== payload.orgs.length) throw new Error("Organization lookup returned incomplete details.");
    return directory;
  }

  async function completeDesktopAuthHandoff(organizationId?: string) {
    const current = continuationRef.current;
    const epoch = sessionEpochRef.current;
    if (!runtimeConfigLoaded || !sessionHydrated || authBusy || !current?.desktopScheme || current.userId !== user?.id || handoffBusyRef.current
      || (current.setup && current.setup.organizationId !== organizationId)) {
      return false;
    }

    handoffBusyRef.current = true;
    setDesktopRedirectBusy(true);
    setDesktopRedirectAttempted(true);
    setAuthError(null);

    try {
      const headers = new Headers();
      if (authToken) {
        headers.set("Authorization", `Bearer ${authToken}`);
      }

      if (organizationId) {
        const selected = await requestJson("/v1/me/active-organization", {
          method: "POST", headers, body: JSON.stringify({ organizationId }),
        });
        if (!selected.response.ok) throw new Error(getErrorMessage(selected.payload, "Could not select your workspace."));
      }
      if (continuationRef.current !== current || epoch !== sessionEpochRef.current) return false;

      const { response, payload } = await requestJson("/api/auth/desktop-handoff", {
        method: "POST",
        headers,
        body: JSON.stringify({ desktopScheme: desktopAuthScheme })
      });
      if (continuationRef.current !== current || epoch !== sessionEpochRef.current) return false;

      if (!response.ok) {
        setAuthError(getErrorMessage(payload, `Desktop handoff failed with ${response.status}.`));
        return false;
      }

      const openworkUrl = getDesktopHandoffOpenworkUrl(payload) ?? "";
      if (!openworkUrl) {
        setAuthError("Desktop handoff succeeded, but no OpenWork redirect URL was returned.");
        return false;
      }

      rememberDesktopHandoffGrant(getDesktopHandoffGrant(payload, openworkUrl));
      setDesktopRedirectUrl(openworkUrl);
      persistContinuation(null);
      clearPendingAuthIntent();
      window.location.assign(openworkUrl);
      return true;
    } catch (error) {
      if (continuationRef.current === current && epoch === sessionEpochRef.current) setAuthError(error instanceof Error ? error.message : "Failed to open OpenWork.");
      return false;
    } finally {
      handoffBusyRef.current = false;
      setDesktopRedirectBusy(false);
    }
  }

  async function completeSetup(organizationId: string) {
    const current = continuationRef.current;
    if (!runtimeConfigLoaded || !sessionHydrated) return false;
    if (!user || (current && current.userId !== user.id)
      || (current?.setup && current.setup.organizationId !== organizationId)) {
      setAuthError("Return to the workspace where you started setup before completing it.");
      return false;
    }
    if (getPendingOrgInvitationId() || getPendingWorkspaceClaimToken()) return false;
    if (current?.desktopScheme) return completeDesktopAuthHandoff(organizationId);
    persistContinuation(null);
    clearPendingAuthIntent();
    return true;
  }

  function getWebHandoffReturnUrl(payload: unknown) {
    if (typeof payload !== "object" || payload === null || !("returnUrl" in payload)) {
      return null;
    }

    const returnUrl = payload.returnUrl;
    return typeof returnUrl === "string" && returnUrl.trim() ? returnUrl.trim() : null;
  }

  async function completeWebAuthHandoff(confirmed = false) {
    if (!webAuthRequested || !user || authBusy || webRedirectBusy || handoffBusyRef.current) {
      return;
    }

    const epoch = sessionEpochRef.current;
    handoffBusyRef.current = true;
    setWebRedirectBusy(true);
    setWebRedirectAttempted(true);
    setAuthError(null);

    try {
      if (!webAuthReturnUrl) {
        setAuthError("Web handoff failed because no return URL was provided.");
        return;
      }

      const headers = new Headers();
      if (authToken) {
        headers.set("Authorization", `Bearer ${authToken}`);
      }

      const { response, payload } = await requestJson("/api/auth/desktop-handoff", {
        method: "POST",
        headers,
        body: JSON.stringify(confirmed ? { returnUrl: webAuthReturnUrl, confirmed: true } : { returnUrl: webAuthReturnUrl })
      });
      if (epoch !== sessionEpochRef.current) return;

      if (response.status === 409 && isRecord(payload) && payload.error === "confirmation_required" && typeof payload.returnHost === "string") {
        setWebAuthConfirmation({
          host: payload.returnHost,
          organizationName: typeof payload.organizationName === "string" ? payload.organizationName : "",
        });
        return;
      }

      if (!response.ok) {
        setAuthError(response.status >= 500 ? "Couldn’t return to OpenWork. Please try again."
          : getErrorMessage(payload, "Couldn’t return to OpenWork."));
        return;
      }

      const grant = getDesktopHandoffGrant(payload, null) ?? "";
      const approvedReturnUrl = getWebHandoffReturnUrl(payload) ?? "";
      if (!grant || !approvedReturnUrl) {
        setAuthError("Web handoff succeeded, but no Cloud return URL was returned.");
        return;
      }

      const redirectUrl = new URL(approvedReturnUrl);
      redirectUrl.searchParams.set("grant", grant);
      window.location.replace(redirectUrl.toString());
    } catch {
      if (epoch === sessionEpochRef.current) setAuthError("Couldn’t return to OpenWork. Please try again.");
    } finally {
      handoffBusyRef.current = false;
      setWebRedirectBusy(false);
    }
  }

  async function resolveUserLandingRoute() {
    if (!runtimeConfigLoaded || !sessionHydrated || !user) {
      return null;
    }

    consumeOrgSelectionRequest();
    const pending = pendingMembershipRoute();
    if (pending) return pending;

    if (continuationRef.current?.userId === user.id && continuationRef.current.setup) {
      return continuationRef.current.setup.route;
    }

    const returnTo = resolveMemberReturnTo(
      new URLSearchParams(window.location.search).get("returnTo"),
      desktopAuthRequested || webAuthRequested,
    );
    if (returnTo) {
      return returnTo;
    }
    if (!desktopAuthRequested && !webAuthRequested) {
      const workbotReturnTo = workbotAuthReturnTo(new URLSearchParams(window.location.search).get("workbotReturnTo"));
      if (workbotReturnTo) return workbotReturnTo;
    }
    if (runtimeConfig === EMPTY_RUNTIME_CONFIG) {
      setAuthError("Could not load workspace configuration. Refresh to try again.");
      return null;
    }

    const epoch = sessionEpochRef.current;
    const generation = ++landingGenerationRef.current;
    const currentContinuation = continuationRef.current;
    const currentUrl = window.location.href;
    const isCurrent = () => epoch === sessionEpochRef.current
      && generation === landingGenerationRef.current
      && continuationRef.current === currentContinuation
      && window.location.href === currentUrl
      && !getPendingOrgInvitationId() && !getPendingWorkspaceClaimToken();
    let directory: Awaited<ReturnType<typeof loadOrgDirectory>>;
    try {
      directory = await loadOrgDirectory();
    } catch (error) {
      if (isCurrent()) setAuthError(error instanceof Error ? error.message : "Could not load your organizations.");
      return null;
    }
    if (!isCurrent()) return null;
    const remembered = await restoreRememberedOrganization({
      userId: user.id,
      organizations: directory.orgs,
      isCurrent,
      loadContext: async (organizationId) => {
        const headers = new Headers({ [ORG_SCOPE_HEADER]: organizationId });
        if (authToken) headers.set("Authorization", `Bearer ${authToken}`);
        const { response, payload } = await requestJson("/v1/org", { method: "GET", headers, cache: "no-store" }, 12000);
        return response.ok ? parseOrgContextPayload(payload) : null;
      },
      setActive: async (organizationId) => {
        const { response, payload } = await requestJson("/api/auth/organization/set-active", {
          method: "POST",
          headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
          body: JSON.stringify({ organizationId }),
        }, 12000);
        if (!response.ok) throw new Error(getErrorMessage(payload, "Could not restore your organization."));
      },
    });
    if (!isCurrent()) return null;
    if (remembered) consumeOrgSelectionRequest();
    else requestOrgSelectionOnNextLoad(directory.orgs);
    if (directory.orgs.length === 0) {
      if (!isSingleOrgMode) continueSetup(null, "/organization");
      return "/organization";
    }

    if (getPendingAuthIntent() === "models") {
      clearPendingAuthIntent();
      return getInferenceRoute();
    }
    return getOrgDashboardRoute();
  }

  function discardPendingSocialAttempt() {
    clearSocialAttempt(window.sessionStorage);
    window.sessionStorage.removeItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
  }

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    discardPendingSocialAttempt();

    sessionEpochRef.current += 1;
    setAuthBusy(true);
    setAuthError(null);
    setSignupPasswordFeedback([]);
    const pendingInvitationId = getPendingOrgInvitationId();
    const submitMode: AuthMode = isSingleOrgMode
      && !runtimeConfig.singleOrgAllowPublicSignup
      && authMode === "sign-up"
      && !pendingInvitationId
      ? "sign-in"
      : authMode;
    const primaryCatch = createPrimaryAuthCatch(authTelemetry);
    const preparePrimaryAttempt = () => authTelemetry.prepare(submitMode, "email",
      submitMode === "sign-up" ? AUTH_ENDPOINTS.signUp : AUTH_ENDPOINTS.signIn);
    try {
      const trimmedEmail = email.trim();
      if (trimmedEmail && await redirectToRequiredSso(trimmedEmail, submitMode, "email", primaryCatch)) {
        return null;
      }
      const attempt = preparePrimaryAttempt();
      const path = submitMode === "sign-up" && pendingInvitationId
        ? `${attempt.endpoint}?invite=${encodeURIComponent(pendingInvitationId)}`
        : attempt.endpoint;
      const body =
        submitMode === "sign-up"
          ? {
              name: authName.trim() || DEFAULT_AUTH_NAME,
              email: trimmedEmail,
              password,
              invite: pendingInvitationId ?? undefined,
            }
          : {
              email: trimmedEmail,
              password
            };

      const { response, payload } = await attemptRequest(attempt, {
        method: "POST",
        body: JSON.stringify(body)
      }, { path, event: "den_auth_submitted", primaryCatch });

      if (!response.ok) {
        if (response.status === 403 && isEmailNotVerifiedError(payload)) {
          openVerificationStep(trimmedEmail, `We sent a verification code to ${trimmedEmail}.`);
          return null;
        }
        const message = getErrorMessage(payload, `Authentication failed with ${response.status}.`);
        if (submitMode === "sign-up" && isSignupPasswordFeedback(payload)) {
          setSignupPasswordFeedback(getSignupPasswordFeedback(payload, message));
          setAuthError(null);
        } else {
          setAuthError(message);
        }
        return null;
      }

      const token = getToken(payload);

      if (submitMode === "sign-up" && !token && signUpReturnedVerifiedUser(payload)) {
        return await finalizeEmailPasswordSignIn(submitMode, trimmedEmail, payload, attempt, primaryCatch);
      }

      if (submitMode === "sign-up" && !token) {
        setUser(null);
        openVerificationStep(trimmedEmail, `We sent a verification code to ${trimmedEmail}.`);
        trackPosthogEvent("den_signup_verification_sent", {
          ...attempt,
          email_domain: getEmailDomain(trimmedEmail),
        });
        return null;
      }
      return await finalizeEmailPasswordSignIn(submitMode, trimmedEmail, payload, attempt, primaryCatch);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown network error";
      setAuthError(message);
      setSignupPasswordFeedback([]);
      primaryCatch.emit(preparePrimaryAttempt);
      return null;
    } finally {
      setAuthBusy(false);
    }
  }

  async function beginSocialAuth(provider: SocialAuthProvider, options?: { loginHint: string }) {
    if (authBusy || typeof window === "undefined") {
      return;
    }

    discardPendingSocialAttempt();
    const shouldTrackSocialSignup = authMode === "sign-up";
    if (shouldTrackSocialSignup) {
      window.sessionStorage.setItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY, provider);
    }

    setAuthBusy(true);
    setAuthError(null);
    setSignupPasswordFeedback([]);
    setAuthInfo(`Redirecting to ${getSocialProviderLabel(provider)}...`);
    let socialStart: AuthAttempt | undefined;
    let redirectReceived = false;

    try {
      const trimmedEmail = email.trim();
      if (trimmedEmail && await redirectToRequiredSso(trimmedEmail, authMode, provider)) {
        if (shouldTrackSocialSignup) {
          window.sessionStorage.removeItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
        }
        return;
      }
      const latestRuntimeConfig = await getRuntimeConfig();
      setRuntimeConfig(latestRuntimeConfig);
      const callbackURL = getSocialCallbackUrl(latestRuntimeConfig.openworkAuthCallbackUrl);
      socialStart = authTelemetry.prepare(authMode, provider, AUTH_ENDPOINTS.socialStart);
      const callback = authAnalyticsEnabled() ? authTelemetry.prepare(authMode, provider, `/api/auth/callback/${provider}`) : null;
      const { response, payload } = await attemptRequest(socialStart, {
        method: "POST",
        body: JSON.stringify({
          provider,
          callbackURL,
          errorCallbackURL: callbackURL,
          ...(callback ? { additionalData: { den_callback_attempt_id: callback.attempt_id } } : {}),
          ...(provider === "google" && options?.loginHint.trim() ? { loginHint: options.loginHint.trim() } : {})
        })
      }, { event: "den_auth_submitted" });

      if (!response.ok) {
        if (shouldTrackSocialSignup) {
          window.sessionStorage.removeItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
        }
        setAuthInfo(getAuthInfoForMode(authMode));
        setAuthError(getErrorMessage(payload, `${getSocialProviderLabel(provider)} sign-in failed with ${response.status}.`));
        setAuthBusy(false);
        return;
      }

      const socialPayload = payload as { url?: unknown } | null;
      const payloadUrl = typeof socialPayload?.url === "string" ? socialPayload.url.trim() : "";
      const headerUrl = response.headers.get("location")?.trim() ?? "";
      const redirectUrl = payloadUrl || headerUrl;

      if (!redirectUrl) {
        authTelemetry.fail(socialStart, authFailure("missing_redirect", response.status));
        if (shouldTrackSocialSignup) {
          window.sessionStorage.removeItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
        }
        setAuthInfo(getAuthInfoForMode(authMode));
        setAuthError(`${getSocialProviderLabel(provider)} sign-in did not return a redirect URL.`);
        setAuthBusy(false);
        return;
      }

      redirectReceived = true;
      if (callback) rememberSocialAttempt(window.sessionStorage, callback);
      window.location.assign(redirectUrl);
    } catch (error) {
      if (socialStart && redirectReceived) authTelemetry.fail(socialStart, authFailure("invalid_response"));
      clearSocialAttempt(window.sessionStorage);
      if (shouldTrackSocialSignup) {
        window.sessionStorage.removeItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
      }
      setAuthInfo(getAuthInfoForMode(authMode));
      setAuthError(error instanceof Error ? error.message : "Unknown network error");
      setAuthBusy(false);
    }
  }

  async function signOut() {
    if (authBusy) {
      return;
    }

    sessionEpochRef.current += 1;
    consumeOrgSelectionRequest();
    persistContinuation(null);
    clearPendingAuthIntent();
    setDesktopRedirectUrl(null);
    setAuthBusy(true);
    setAuthError(null);

    try {
      await requestJson("/api/auth/sign-out", {
        method: "POST",
        headers: authToken ? { Authorization: `Bearer ${authToken}` } : undefined,
        body: JSON.stringify({})
      });
    } catch {
    } finally {
      setAuthBusy(false);
    }

    authTelemetry.reset();
    clearSocialAttempt(window.sessionStorage);
    setUser(null);
    setAuthToken(null);
    setHydratedSession({ token: null });
    setWebRedirectAttempted(false);
    setWebAuthConfirmation(null);
    setDesktopRedirectUrl(null);
    setDesktopRedirectAttempted(false);
    setAuthMode("sign-up");
    setEmail("");
    setAuthName("");
    setPassword("");
    setAuthInfo(getAuthInfoForMode("sign-up"));
    resetPosthogUser();
    trackPosthogEvent("den_signout_completed", { method: "manual" });

    if (typeof window !== "undefined") {
      window.sessionStorage.removeItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
      window.sessionStorage.removeItem(PENDING_ORG_INVITATION_STORAGE_KEY);
      window.sessionStorage.removeItem(PENDING_WORKSPACE_CLAIM_STORAGE_KEY);
    }
  }

  async function updateUserProfile(input: { firstName: string; lastName: string }) {
    const { response, payload } = await requestJson(
      "/v1/me/profile",
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
      12000,
    );

    if (!response.ok) {
      throw new Error(getErrorMessage(payload, `Failed to update profile (${response.status}).`));
    }

    const nextUser = getUser(payload);
    if (!nextUser) {
      throw new Error("Profile update response did not include a user.");
    }

    setUser(nextUser);
    identifyPosthogUser(nextUser);
    return nextUser;
  }

  function retryMemberAuthCheck() {
    resetRuntimeConfig();
    setRuntimeConfig(EMPTY_RUNTIME_CONFIG);
    setRuntimeConfigLoaded(false);
    setHydratedSession(null);
    setMemberAuthCheckError(null);
    setMemberAuthCheckStatus("checking");
    setMemberAuthCheckAttempt((current) => current + 1);
  }

  useEffect(() => {
    let cancelled = false;

    void getRuntimeConfig().then((config) => {
      if (cancelled) return;
      if (config === EMPTY_RUNTIME_CONFIG) {
        setMemberAuthCheckError("Could not load workspace configuration.");
        setMemberAuthCheckStatus("error");
        return;
      }
      setRuntimeConfig(config);
      setRuntimeConfigLoaded(true);
    });

    return () => {
      cancelled = true;
    };
  }, [memberAuthCheckAttempt]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const requestedMode = normalizeAuthModeParam(params.get("mode"));
    if (requestedMode) {
      setAuthMode(requestedMode);
    }

    const web = params.get("webAuth") === "1";
    if (!web) {
      const stored = parseSetupContinuation(window.sessionStorage.getItem(SETUP_CONTINUATION_KEY));
      persistContinuation(params.get("desktopAuth") === "1"
        ? { userId: stored?.userId ?? null, setup: stored?.setup ?? null, at: Date.now(),
            desktopScheme: "openwork" }
        : stored);
    }
    setWebAuthRequested(web);
    setChooseWebAccount(web && params.get("prompt") === "select_account");
    const requestedWebReturnUrl = params.get("webAuthReturn")?.trim() ?? "";
    setWebAuthReturnUrl(requestedWebReturnUrl || null);

    const invitationId = params.get("invite")?.trim() ?? "";
    if (invitationId) {
      window.sessionStorage.setItem(PENDING_ORG_INVITATION_STORAGE_KEY, invitationId);
    }

    const requestedIntent = normalizeAuthIntentParam(params.get("intent"));
    if (requestedIntent) {
      window.sessionStorage.setItem(PENDING_AUTH_INTENT_STORAGE_KEY, requestedIntent);
    }
  }, []);

  useEffect(() => {
    window.localStorage.removeItem("openwork:web:last-worker");
    window.localStorage.removeItem("openwork:web:onboarding-intent");
  }, []);

  useEffect(() => {
    if (authToken) {
      window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, authToken);
    } else {
      window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    }
  }, [authToken]);

  useEffect(() => {
    if (runtimeConfigLoaded) return;
    const request = requestSession(authToken);
    request.catch(() => undefined);
    earlySessionRequestRef.current = { token: authToken, epoch: sessionEpochRef.current, request };
  }, [authToken, runtimeConfigLoaded]);

  useEffect(() => {
    if (!runtimeConfigLoaded) {
      return;
    }

    let cancelled = false;
    setHydratedSession(null);
    setMemberAuthCheckError(null);
    setMemberAuthCheckStatus("checking");

    const hydrateSession = async () => {
      const epoch = sessionEpochRef.current;
      const early = earlySessionRequestRef.current;
      earlySessionRequestRef.current = null;
      const started = early && early.token === authToken && early.epoch === epoch ? early.request : null;
      try {
        await refreshSession(true, () => !cancelled, started);
        if (!cancelled && epoch === sessionEpochRef.current) {
          setHydratedSession({ token: authToken });
          setMemberAuthCheckStatus("ready");
        }
      } catch {
        if (!cancelled && epoch === sessionEpochRef.current) {
          setMemberAuthCheckError("Could not check your sign-in status.");
          setMemberAuthCheckStatus("error");
        }
      }
    };

    void hydrateSession();

    return () => {
      cancelled = true;
    };
  }, [authToken, runtimeConfigLoaded]);

  useEffect(() => {
    return () => { landingGenerationRef.current += 1; };
  }, [user?.id, authToken, sessionHydrated]);

  useEffect(() => {
    if (!user) {
      return;
    }

    identifyPosthogUser(user);
  }, [user?.id]);

  useEffect(() => {
    const storage = window.sessionStorage;
    const attempt = readSocialAttempt(storage);
    const error = new URLSearchParams(window.location.search).get("error");
    if (attempt && error !== null) {
      clearSocialAttempt(storage);
      storage.removeItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
      authTelemetry.resume(attempt);
      authTelemetry.submitted(attempt);
      authTelemetry.fail(attempt, classifySocialCallbackFailure(error));
      return;
    }
    if (!user || !sessionHydrated) return;

    const pendingSocialSignup = storage.getItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
    if (attempt) {
      clearSocialAttempt(storage);
      storage.removeItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
      authTelemetry.resume(attempt);
      authTelemetry.submitted(attempt);
      trackPosthogEvent(attempt.mode === "sign-up" ? "den_signup_completed" : "den_signin_completed", {
        ...attempt, email_domain: getEmailDomain(user.email),
      });
    } else if (pendingSocialSignup === "google" || pendingSocialSignup === "github") {
      storage.removeItem(PENDING_SOCIAL_SIGNUP_STORAGE_KEY);
      trackPosthogEvent("den_signup_completed", {
        mode: "sign-up", method: pendingSocialSignup, email_domain: getEmailDomain(user.email),
      });
    }
  }, [authTelemetry, sessionHydrated, user]);

  useEffect(() => {
    if (!runtimeConfigLoaded || !sessionHydrated || !user || !continuation) return;
    if (continuation.userId && continuation.userId !== user.id) {
      persistContinuation(null);
      setDesktopRedirectUrl(null);
      setDesktopRedirectAttempted(false);
      clearPendingAuthIntent();
    } else if (!continuation.userId) {
      persistContinuation({ ...continuation, userId: user.id });
    }
  }, [runtimeConfigLoaded, sessionHydrated, user?.id, continuation]);

  useEffect(() => {
    const current = continuationRef.current;
    if (!runtimeConfigLoaded || !sessionHydrated || !user || current?.userId !== user.id || !current.setup) return;
    if (["/dashboard/onboarding/people", "/dashboard/onboarding/tools", "/dashboard/onboarding"].includes(pathname)
      && current.setup.route !== pathname) {
      persistContinuation({ ...current, setup: { ...current.setup, route: pathname } });
    }
  }, [pathname, user?.id, runtimeConfigLoaded, sessionHydrated]);

  useEffect(() => {
    if (!runtimeConfigLoaded || !sessionHydrated || authBusy || !desktopAuthRequested || !user || continuation?.userId !== user.id
      || setupPending || desktopRedirectUrl || desktopRedirectBusy || desktopRedirectAttempted) return;
    if (pathname === "/join-org" || pathname === "/workspace-claim") return;
    const pending = pendingMembershipRoute();
    if (pending) {
      router.replace(pending);
      return;
    }
    if (runtimeConfig === EMPTY_RUNTIME_CONFIG) {
      setAuthError("Could not load workspace configuration. Refresh to try again.");
      setDesktopRedirectAttempted(true);
      return;
    }
    let cancelled = false;
    const current = continuationRef.current;
    const epoch = sessionEpochRef.current;
    void loadOrgDirectory().then((directory) => {
      if (cancelled || epoch !== sessionEpochRef.current || continuationRef.current !== current || getPendingOrgInvitationId() || getPendingWorkspaceClaimToken()) return;
      if (directory.orgs.length === 0) {
        if (!isSingleOrgMode) {
          persistContinuation({ userId: user.id, desktopScheme: desktopAuthScheme, setup: { organizationId: null, route: "/organization" }, at: Date.now() });
        }
        router.replace("/organization");
        return;
      }
      void completeDesktopAuthHandoff();
    }).catch((error: unknown) => {
      if (!cancelled && epoch === sessionEpochRef.current) {
        setAuthError(error instanceof Error ? error.message : "Could not load your organizations.");
        setDesktopRedirectAttempted(true);
      }
    });
    return () => { cancelled = true; };
  }, [runtimeConfig, runtimeConfigLoaded, isSingleOrgMode, sessionHydrated, authBusy, desktopAuthRequested, user?.id, authToken, continuation?.userId, setupPending, pathname, desktopRedirectUrl, desktopRedirectBusy, desktopRedirectAttempted, desktopAuthScheme]);

  useEffect(() => {
    if (!runtimeConfigLoaded || !sessionHydrated || !webAuthRequested || chooseWebAccount || !user || authBusy || webRedirectBusy || webRedirectAttempted
      || pathname === "/join-org" || pathname === "/workspace-claim") {
      return;
    }
    const pending = pendingMembershipRoute();
    if (pending) {
      router.replace(pending);
      return;
    }

    void completeWebAuthHandoff();
  }, [runtimeConfigLoaded, sessionHydrated, webAuthRequested, chooseWebAccount, webAuthReturnUrl, user?.id, authToken, authBusy, webRedirectBusy, webRedirectAttempted, pathname, router]);

  const showAuthFeedback = authInfo !== getAuthInfoForMode(authMode) || authError !== null;

  const value: DenFlowContextValue = {
    authMode,
    setAuthMode,
    email,
    setEmail,
    authName,
    setAuthName,
    password,
    setPassword,
    verificationCode,
    setVerificationCode,
    verificationRequired,
    authBusy,
    authInfo,
    authError,
    signupPasswordFeedback,
    user,
    sessionHydrated,
    memberAuthCheckStatus,
    memberAuthCheckError,
    retryMemberAuthCheck,
    desktopAuthRequested,
    desktopAuthScheme,
    setupPending,
    setupOrganizationId: setupPending ? continuation?.setup?.organizationId ?? null : null,
    continueSetup,
    completeSetup,
    webAuthRequested,
    webSignInStep: !webAuthRequested || !user ? null : chooseWebAccount ? "choose"
      : webRedirectAttempted && authError ? "retry" : "returning",
    continueWebSignIn: () => {
      if (authBusy || webRedirectBusy || webAuthConfirmation) return;
      setAuthError(null);
      setWebRedirectAttempted(false);
      setChooseWebAccount(false);
    },
    webAuthConfirmation,
    confirmWebAuthHandoff: () => {
      void completeWebAuthHandoff(true);
    },
    cancelWebAuthHandoff: () => {
      sessionEpochRef.current += 1;
      setAuthError(null);
      setWebAuthConfirmation(null);
      setWebAuthRequested(false);
      setWebAuthReturnUrl(null);
    },
    desktopRedirectUrl,
    desktopRedirectBusy,
    retryDesktopAuthHandoff: () => {
      if (handoffBusyRef.current || setupPending) return;
      setAuthError(null);
      setDesktopRedirectAttempted(false);
    },
    showAuthFeedback,
    submitAuth,
    submitVerificationCode,
    resendVerificationCode,
    trackAuthFormShown,
    requestLoginOptions,
    cancelVerification,
    beginSocialAuth,
    signOut,
    revalidateSession: () => refreshSession(true),
    updateUserProfile,
    resolveUserLandingRoute,
    runtimeConfig,
    runtimeConfigLoaded,
  };

  return createElement(DenFlowContext.Provider, { value }, children);
}

export function useDenFlow() {
  const value = useContext(DenFlowContext);
  if (!value) {
    throw new Error("useDenFlow must be used within DenFlowProvider.");
  }
  return value;
}
