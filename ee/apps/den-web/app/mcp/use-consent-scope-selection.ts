"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { requestJson } from "../(den)/_lib/den-flow";
import { FIRST_PARTY_APP_CLIENT_IDS } from "./client-trust-constants";
import { endWiderGrant, reportAccessControlsUsed } from "./consent-grant";
import { consentSelection } from "./consent-scope-choices";

export type ConsentProfile = { partialScopes: boolean; accessControls: boolean };

const LEGACY_PROFILE: ConsentProfile = { partialScopes: false, accessControls: false };

export async function fetchConsentProfile(clientId: string, organizationId: string | null = null): Promise<ConsentProfile> {
  try {
    const query = new URLSearchParams({ client_id: clientId, ...(organizationId ? { organization_id: organizationId } : {}) });
    const { response, payload } = await requestJson(`/v1/oauth/consent-profile?${query}`, { method: "GET" }, 4000);
    if (!response.ok || typeof payload !== "object" || payload === null) return LEGACY_PROFILE;
    const partialScopes = "partialScopes" in payload && payload.partialScopes === true;
    return { partialScopes, accessControls: partialScopes && "accessControls" in payload && payload.accessControls === true };
  } catch {
    return LEGACY_PROFILE;
  }
}

export function consentProfileTarget(clientId: string | null, organizationId: string | null) {
  if (!clientId || FIRST_PARTY_APP_CLIENT_IDS.has(clientId)) return null;
  if (organizationId) return { clientId, organizationId };
  return /^https:\/\//i.test(clientId) ? { clientId, organizationId: null } : null;
}

export function createConsentProfileCheck(clientId: string, organizationId: string | null = null) {
  let request: Promise<ConsentProfile> | undefined;
  const read = () => request ??= fetchConsentProfile(clientId, organizationId);
  return {
    read,
    async scopeForApproval(displayed: ReturnType<typeof consentSelection>) {
      if (displayed.empty || (!displayed.partial && (await read()).partialScopes)) return null;
      return displayed.approved;
    },
  };
}

export function useConsentScopeSelection(oauthQuery: string | null, organizationId: string | null = null) {
  const params = new URLSearchParams(oauthQuery ?? "");
  const clientId = params.get("client_id");
  const target = consentProfileTarget(clientId, organizationId);
  const targetClientId = target?.clientId ?? null;
  const targetOrganizationId = target?.organizationId ?? null;
  const check = useMemo(() => targetClientId ? createConsentProfileCheck(targetClientId, targetOrganizationId) : null, [targetClientId, targetOrganizationId]);
  const activeCheck = useRef(check);
  const [profile, setProfile] = useState<{ check: typeof check; value: ConsentProfile } | null>(null);
  const [selection, setSelection] = useState<{ query: string | null; excluded: string[] } | null>(null);

  useEffect(() => {
    activeCheck.current = check;
    if (!check) return;
    void check.read().then((value) => {
      if (activeCheck.current === check) setProfile({ check, value });
    });
    return () => { activeCheck.current = null; };
  }, [check]);

  const current = check !== null && profile?.check === check ? profile.value : LEGACY_PROFILE;
  const excluded = selection?.query === oauthQuery ? selection.excluded : [];
  const consent = consentSelection(params.get("scope"), current.partialScopes, excluded, current.accessControls);

  function setChecked(scope: string, checked: boolean) {
    setSelection((current) => {
      const previous = current?.query === oauthQuery ? current.excluded : [];
      return { query: oauthQuery, excluded: checked ? previous.filter((item) => item !== scope) : [...previous, scope] };
    });
  }

  const cannotApprove = oauthQuery === null || consent.empty;
  async function scopeForApproval() {
    if (cannotApprove) return null;
    if (!check) return consent.approved;
    const approved = await check.scopeForApproval(consent);
    return activeCheck.current === check ? approved : null;
  }

  async function applyNarrowedApproval(scope: string) {
    if (!consent.accessControls || !consent.narrowed || !targetClientId || !targetOrganizationId) return true;
    reportAccessControlsUsed(targetOrganizationId);
    return endWiderGrant({ clientId: targetClientId, organizationId: targetOrganizationId, approved: scope });
  }

  return {
    requested: consent.requested, partial: consent.partial, choices: consent.choices, empty: consent.empty,
    accessControls: consent.accessControls, staysConnected: consent.staysConnected,
    setChecked, scopeForApproval, applyNarrowedApproval, cannotApprove,
    hintId: consent.empty ? "consent-permission-hint" : undefined,
  };
}
