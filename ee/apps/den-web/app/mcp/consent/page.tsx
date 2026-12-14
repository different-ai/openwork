"use client";

import { X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { OnboardingTexture } from "../../(den)/_components/onboarding-texture";
import { SetupFrame } from "../../(den)/_components/setup-frame";
import {
  SetupErrorLine,
  SetupFacts,
  SetupPanelBody,
  SetupPanelTitle,
  SetupQuietButton,
  SetupStatus,
} from "../../(den)/_components/setup-frame-parts";
import { denApiCredentials, denBrowserEndpoint } from "../../(den)/_lib/den-api-origin";
import { describeMcpOAuthError } from "../../(den)/_lib/mcp-oauth-route";
import { getRuntimeConfig } from "../../(den)/_lib/runtime-config";
import { McpReturnLine, McpUnverifiedAppWarning, mcpIdentityFacts, useMcpRedirect } from "../client-identity";
import { CHANGE_PERMISSIONS_ERROR, McpConsentPermissions, McpTechnicalDetails } from "../consent-permissions";
import { McpStoryTiles, mcpStoryCopy } from "../mcp-story";
import { useConsentScopeSelection } from "../use-consent-scope-selection";
import { useLocationQuery } from "../use-location-query";
import { useMcpClient } from "../use-mcp-client";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function requestJson(path: string, init?: RequestInit) {
  await getRuntimeConfig();
  const endpoint = denBrowserEndpoint(path);
  const response = await fetch(endpoint, {
    credentials: denApiCredentials(endpoint),
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const payload: unknown = await response.json().catch(() => null);
  return { response, payload };
}

function readActiveWorkspace(payload: unknown): { id: string | null; name: string | null } {
  if (!isRecord(payload) || !Array.isArray(payload.orgs)) return { id: null, name: null };
  const active = payload.orgs.find((org) => isRecord(org) && org.isActive === true) ?? payload.orgs[0];
  if (!isRecord(active)) return { id: null, name: null };
  return {
    id: active.isActive === true && typeof active.id === "string" ? active.id : null,
    name: typeof active.name === "string" && active.name.trim() ? active.name.trim() : null,
  };
}

function readEmail(payload: unknown): string | null {
  return isRecord(payload) && isRecord(payload.user) && typeof payload.user.email === "string" ? payload.user.email : null;
}

export default function McpConsentPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"accept" | "deny" | null>(null);
  const [denied, setDenied] = useState(false);
  const [workspace, setWorkspace] = useState<{ id: string | null; name: string | null }>({ id: null, name: null });
  const workspaceName = workspace.name;
  const [email, setEmail] = useState<string | null>(null);
  const locationQuery = useLocationQuery();
  const oauthQuery = locationQuery ?? "";
  const selection = useConsentScopeSelection(locationQuery, workspace.id);
  const client = useMcpClient(oauthQuery);
  const redirect = useMcpRedirect(oauthQuery);
  const story = mcpStoryCopy(client);
  const actor = client.name ?? "This app";

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [me, orgs] = await Promise.all([requestJson("/v1/me", { method: "GET" }), requestJson("/v1/me/orgs", { method: "GET" })]);
      if (cancelled) return;
      setEmail(me.response.ok ? readEmail(me.payload) : null);
      setWorkspace(orgs.response.ok ? readActiveWorkspace(orgs.payload) : { id: null, name: null });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function decide(accept: boolean) {
    if (accept && selection.cannotApprove) return;
    setBusy(accept ? "accept" : "deny");
    setError(null);
    const scope = accept ? await selection.scopeForApproval() : selection.requested;
    if (scope === null) {
      setBusy(null);
      return;
    }
    if (accept && !(await selection.applyNarrowedApproval(scope))) {
      setBusy(null);
      setError(CHANGE_PERMISSIONS_ERROR);
      return;
    }
    const result = await requestJson("/api/auth/oauth2/consent", {
      method: "POST",
      body: JSON.stringify({ accept, scope, oauth_query: oauthQuery }),
    });
    const url = isRecord(result.payload) && typeof result.payload.url === "string" ? result.payload.url : null;
    if (!result.response.ok) {
      setBusy(null);
      setError(describeMcpOAuthError(result.payload, accept ? `Could not authorize ${client.name ?? "this app"}. Try again.` : "Could not deny this request. Try again."));
      return;
    }
    if (url) {
      window.location.href = url;
      return;
    }
    if (!accept) {
      setDenied(true);
      setBusy(null);
      return;
    }
    window.location.reload();
  }

  const frame = (children: ReactNode) => (
    <SetupFrame
      title={story.title}
      description={story.description}
      aside={<McpStoryTiles client={client} workspaceName={workspaceName} appHost={redirect?.host ?? null} />}
      panelVisual={<OnboardingTexture />}
    >
      <div data-testid="mcp-consent">{children}</div>
    </SetupFrame>
  );

  if (denied) {
    return frame(<SetupStatus icon={<X className="size-5" strokeWidth={1.5} />} title="Nothing was authorized" line="You can close this tab." />);
  }

  const identity = mcpIdentityFacts(client, redirect);
  const appName = client.name ?? "this app";

  return frame(
    <SetupPanelBody>
      <SetupPanelTitle>{`Allow ${appName} to use ${workspaceName ?? "your workspace"}?`}</SetupPanelTitle>
      <div data-testid="mcp-client-identity">
        <SetupFacts
          rows={[
            identity.app,
            { label: "Workspace", value: workspaceName ?? "…" },
            identity.returnsTo,
            { label: "Account", value: email ?? "…" },
          ]}
        />
      </div>
      <McpConsentPermissions selection={selection} actor={actor} busy={busy !== null} decline="deny" />
      <div className="flex flex-col gap-3.5">
        <McpUnverifiedAppWarning redirect={redirect} client={client} />
        <McpReturnLine client={client} redirect={redirect} />
        {error ? <SetupErrorLine>{error}</SetupErrorLine> : null}
        <button type="button" className="den-button-primary w-full" disabled={busy !== null || selection.cannotApprove} aria-describedby={selection.hintId} onClick={() => void decide(true)}>
          {busy === "accept" ? "Authorizing…" : client.name ? `Authorize ${client.name}` : "Authorize this app"}
        </button>
        <div className="flex items-start justify-between gap-4">
          <McpTechnicalDetails scope={selection.requested} clientId={client.clientId} redirect={redirect} />
          <SetupQuietButton onClick={() => void decide(false)} disabled={busy !== null}>
            Deny
          </SetupQuietButton>
        </div>
      </div>
    </SetupPanelBody>,
  );
}
