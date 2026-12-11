"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { requestJson } from "../(den)/_lib/den-flow";
import { consentSelection } from "./consent-scope-choices";

export async function fetchPartialScopes(clientId: string): Promise<boolean> {
  try {
    const { response, payload } = await requestJson(`/v1/oauth/consent-profile?${new URLSearchParams({ client_id: clientId })}`, { method: "GET" }, 4000);
    return response.ok && typeof payload === "object" && payload !== null && "partialScopes" in payload && payload.partialScopes === true;
  } catch {
    return false;
  }
}

export function createConsentProfileCheck(clientId: string) {
  let request: Promise<boolean> | undefined;
  const read = () => request ??= fetchPartialScopes(clientId);
  return {
    read,
    async scopeForApproval(displayed: ReturnType<typeof consentSelection>) {
      if (displayed.empty || (!displayed.partial && await read())) return null;
      return displayed.approved;
    },
  };
}

export function useConsentScopeSelection(oauthQuery: string | null) {
  const params = new URLSearchParams(oauthQuery ?? "");
  const clientId = params.get("client_id");
  const profileId = clientId && /^https:\/\//i.test(clientId) ? clientId : null;
  const check = useMemo(() => profileId ? createConsentProfileCheck(profileId) : null, [profileId]);
  const activeCheck = useRef(check);
  const [profile, setProfile] = useState<{ check: typeof check; partialScopes: boolean } | null>(null);
  const [selection, setSelection] = useState<{ query: string | null; excluded: string[] } | null>(null);

  useEffect(() => {
    activeCheck.current = check;
    if (!check) return;
    void check.read().then((partialScopes) => {
      if (activeCheck.current === check) setProfile({ check, partialScopes });
    });
    return () => { activeCheck.current = null; };
  }, [check]);

  const partial = check !== null && profile?.check === check && profile.partialScopes;
  const excluded = selection?.query === oauthQuery ? selection.excluded : [];
  const consent = consentSelection(params.get("scope"), partial, excluded);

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

  return {
    requested: consent.requested, partial: consent.partial, choices: consent.choices, empty: consent.empty,
    setChecked, scopeForApproval, cannotApprove,
    hintId: consent.empty ? "consent-permission-hint" : undefined,
  };
}
