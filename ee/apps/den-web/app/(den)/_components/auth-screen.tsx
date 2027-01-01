"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { isSamePathname } from "../_lib/client-route";
import { getMcpOAuthSelectOrganizationRoute } from "../_lib/mcp-oauth-route";
import { useDenFlow } from "../_providers/den-flow-provider";
import { AuthPanel } from "./auth-panel";
import { OnboardingTexture } from "./onboarding-texture";
import { McpAppFact, McpStoryTiles, mcpStoryCopy } from "../../mcp/mcp-story";
import { useMcpClient } from "../../mcp/use-mcp-client";
import { isSignInOnly, isWorkbotSignIn } from "../../mcp/workbot-sign-in";
import { SetupFrame } from "./setup-frame";
import { SetupFacts, SetupPanelBody, SetupSkeletonRows } from "./setup-frame-parts";
import { TemporaryAuthNotice } from "./temporary-auth-notice";
import { MemberAuthCheckError } from "./member-auth-guard";
import { DenButton } from "./ui/button";

function WebAccountChoice() {
  const { user, authBusy, authError, webSignInStep, signOut, continueWebSignIn } = useDenFlow();
  const retry = webSignInStep === "retry";
  return (
    <div className="grid gap-4">
      <h1 className="den-title-lg">Continue to OpenWork?</h1>
      <p className="den-copy [overflow-wrap:anywhere]">You’re signed in as {user?.email}.</p>
      {retry && <p role="alert" className="den-copy">{authError}</p>}
      <div className="grid gap-2">
        <DenButton type="button" className="min-h-11" disabled={authBusy} onClick={continueWebSignIn}>{retry ? "Try again" : "Continue"}</DenButton>
        <DenButton type="button" className="min-h-11" variant="secondary" loading={authBusy} onClick={() => void signOut()}>Use a different account</DenButton>
      </div>
      <p className="text-xs text-[var(--dls-text-secondary)]">Switching accounts signs you out of the dashboard in this browser.</p>
    </div>
  );
}

function WebsiteSignInConfirmation() {
  const { user, authError, webAuthConfirmation, confirmWebAuthHandoff, cancelWebAuthHandoff } = useDenFlow();
  if (!webAuthConfirmation) {
    return null;
  }

  const organization = webAuthConfirmation.organizationName || "Your organization";
  return (
    <div className="grid gap-5" data-testid="web-handoff-confirmation">
      <h1 className="den-title-lg">Sign in to {webAuthConfirmation.host}?</h1>
      <p className="den-copy">
        {organization} approved this website. It will be signed in as {user?.email ?? "you"} and can work in {organization} only.
      </p>
      {authError ? <p className="den-copy" role="alert">{authError}</p> : null}
      <div className="flex flex-wrap gap-3">
        <DenButton type="button" onClick={confirmWebAuthHandoff}>Continue</DenButton>
        <DenButton type="button" variant="secondary" onClick={cancelWebAuthHandoff}>Cancel</DenButton>
      </div>
    </div>
  );
}

function SessionStatusPanel({ mode }: { mode: "checking" | "redirecting" }) {
  const status = mode === "checking"
    ? {
        title: "Checking account",
        body: "If you are already signed in, we will open your workspace. Otherwise you can continue here.",
      }
    : {
        title: "Opening workspace",
        body: "You are signed in. We are taking you to the right Cloud destination.",
      };

  return (
    <div className="grid gap-6" role="status" aria-live="polite">
      <div className="grid gap-3">
        <p className="den-eyebrow">Account</p>
        <div className="rounded-[1.5rem] border border-[var(--dls-border)] bg-[var(--dls-hover)]/60 p-4">
          <div className="flex items-start gap-3">
            <span className="relative mt-1 flex h-2.5 w-2.5 shrink-0">
              <span className="absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full bg-[var(--dls-text-primary)] opacity-30" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--dls-text-primary)]" />
            </span>
            <div className="min-w-0">
              <p className="m-0 text-[14px] font-medium text-[var(--dls-text-primary)]">{status.title}</p>
              <p className="mt-1 text-[13px] leading-6 text-[var(--dls-text-secondary)]">{status.body}</p>
            </div>
          </div>
        </div>
      </div>
      <p className="m-0 text-xs leading-5 text-[var(--dls-text-secondary)]">
        No action needed.
      </p>
    </div>
  );
}

export function AuthScreen({ agentSignIn = false }: { agentSignIn?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const routingRef = useRef(false);
  const { user, runtimeConfigLoaded, sessionHydrated, memberAuthCheckStatus, desktopAuthRequested, setupPending, authError, webAuthRequested, webSignInStep, webAuthConfirmation, resolveUserLandingRoute } = useDenFlow();
  const hasResolvedSession = runtimeConfigLoaded && sessionHydrated && Boolean(user) && !authError && (!desktopAuthRequested || setupPending) && !webAuthRequested;

  useEffect(() => {
    if (!hasResolvedSession || routingRef.current) {
      return;
    }

    const oauthRoute = typeof window === "undefined" ? null : getMcpOAuthSelectOrganizationRoute(window.location.search);
    if (oauthRoute && !isSamePathname(pathname, oauthRoute)) {
      router.replace(oauthRoute);
      return;
    }

    routingRef.current = true;
    void resolveUserLandingRoute()
      .then((target) => {
        if (target && !isSamePathname(pathname, target)) {
          router.replace(target);
        }
      })
      .finally(() => {
        routingRef.current = false;
      });
  }, [hasResolvedSession, pathname, resolveUserLandingRoute, router]);

  if (agentSignIn) {
    return <AgentSignInScreen status={memberAuthCheckStatus === "error" ? "error" : !runtimeConfigLoaded || !sessionHydrated ? "checking" : hasResolvedSession ? "redirecting" : null} />;
  }

  return (
    <SetupFrame
      step="account"
      single={webAuthRequested}
      panelVisual={<OnboardingTexture />}
      title=""
      description="One account for your desktop, your tools, and your team."
    >
      <div data-testid="auth-landing-frame">
        <div data-testid="auth-landing-form">
          {memberAuthCheckStatus === "error" ? (
            <MemberAuthCheckError />
          ) : !runtimeConfigLoaded || !sessionHydrated ? (
            <SessionStatusPanel mode="checking" />
          ) : webAuthConfirmation && user ? (
            <WebsiteSignInConfirmation />
          ) : webSignInStep === "choose" || webSignInStep === "retry" ? (
            <WebAccountChoice />
          ) : hasResolvedSession || webSignInStep === "returning" ? (
            <SessionStatusPanel mode="redirecting" />
          ) : (
            <div className="grid gap-5">
              <TemporaryAuthNotice />
              <AuthPanel bare emailFirstFlow emailStepContent={{ title: "Start using OpenWork." }} />
            </div>
          )}
        </div>
      </div>
    </SetupFrame>
  );
}

function AgentSignInScreen({ status }: { status: "checking" | "redirecting" | "error" | null }) {
  const [oauthQuery, setOauthQuery] = useState("");
  useEffect(() => {
    setOauthQuery(window.location.search.replace(/^\?/, ""));
  }, []);
  const client = useMcpClient(oauthQuery);
  const story = mcpStoryCopy(client);
  const workbot = isWorkbotSignIn(oauthQuery);
  const signInOnly = isSignInOnly(oauthQuery);
  return (
    <SetupFrame
      workbot={workbot}
      title={story.title}
      description={story.description}
      aside={<McpStoryTiles client={client} workspaceName={null} />}
      panelVisual={<OnboardingTexture />}
    >
      <div data-testid="auth-landing-frame">
        <div data-testid="auth-landing-form">
          <SetupPanelBody>
            {workbot ? null : <SetupFacts rows={[{ label: "Signing in for", value: <McpAppFact client={client} /> }]} />}
            {status === "error" ? (
              <MemberAuthCheckError />
            ) : status ? (
              workbot ? <SetupSkeletonRows /> : <SessionStatusPanel mode={status} />
            ) : (
              <AuthPanel
                bare
                emailFirstFlow
                socialFirst
                signInOnly={signInOnly}
                emailStepContent={
                  signInOnly
                    ? { title: workbot ? "Sign in to Workbot" : "Sign in to OpenWork", copy: "Use your existing OpenWork account. To get one, ask your workspace admin." }
                    : workbot
                      ? { title: "Sign in to Workbot" }
                      : { title: "Create your account.", copy: "Already have an account? Enter your email and we\u2019ll find it." }
                }
              />
            )}
          </SetupPanelBody>
        </div>
      </div>
    </SetupFrame>
  );
}
