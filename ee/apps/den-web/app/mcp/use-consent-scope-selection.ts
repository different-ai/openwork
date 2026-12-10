"use client";

import { useEffect, useState } from "react";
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

export function useConsentScopeSelection(oauthQuery: string | null) {
  const params = new URLSearchParams(oauthQuery ?? "");
  const clientId = params.get("client_id");
  const profileId = clientId && /^https:\/\//i.test(clientId) ? clientId : null;
  const [profile, setProfile] = useState<{ id: string; partialScopes: boolean } | null>(null);
  const [selection, setSelection] = useState<{ query: string | null; excluded: string[] } | null>(null);

  useEffect(() => {
    if (!profileId) return;
    let cancelled = false;
    void fetchPartialScopes(profileId).then((partialScopes) => {
      if (!cancelled) setProfile({ id: profileId, partialScopes });
    });
    return () => { cancelled = true; };
  }, [profileId]);

  const partial = profileId !== null && profile?.id === profileId && profile.partialScopes;
  const excluded = selection?.query === oauthQuery ? selection.excluded : [];
  const consent = consentSelection(params.get("scope"), partial, excluded);

  function setChecked(scope: string, checked: boolean) {
    setSelection((current) => {
      const previous = current?.query === oauthQuery ? current.excluded : [];
      return { query: oauthQuery, excluded: checked ? previous.filter((item) => item !== scope) : [...previous, scope] };
    });
  }

  return {
    ...consent, setChecked,
    cannotApprove: oauthQuery === null || (profileId !== null && profile?.id !== profileId) || consent.empty,
    hintId: consent.empty ? "consent-permission-hint" : undefined,
  };
}
