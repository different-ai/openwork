"use client";

import { useEffect, useState } from "react";
import { requestJson } from "../(den)/_lib/den-flow";
import { consentScopeChoices, selectedConsentScope } from "./consent-scope-choices";

export function useConsentScopeSelection(oauthQuery: string | null) {
  const params = new URLSearchParams(oauthQuery ?? "");
  const clientId = params.get("client_id");
  const profileId = clientId && /^https:\/\//i.test(clientId) ? clientId : null;
  const [profile, setProfile] = useState<{ id: string; partialScopes: boolean } | null>(null);
  const [selection, setSelection] = useState<{ query: string | null; excluded: string[] } | null>(null);

  useEffect(() => {
    if (!profileId) return;
    let cancelled = false;
    void requestJson(`/v1/oauth/consent-profile?${new URLSearchParams({ client_id: profileId })}`, { method: "GET" }, 4000)
      .then(({ response, payload }) => response.ok && typeof payload === "object" && payload !== null && "partialScopes" in payload && payload.partialScopes === true)
      .catch(() => false)
      .then((partialScopes) => { if (!cancelled) setProfile({ id: profileId, partialScopes }); });
    return () => { cancelled = true; };
  }, [profileId]);

  const partial = profileId !== null && profile?.id === profileId && profile.partialScopes;
  const requested = params.get("scope") ?? (partial ? "" : "openid profile email mcp:read");
  const excluded = selection?.query === oauthQuery ? selection.excluded : [];
  const choices = consentScopeChoices(requested).map((choice) => ({ ...choice, checked: !excluded.includes(choice.label) }));
  const approved = partial ? selectedConsentScope(requested, choices.filter((choice) => choice.checked).flatMap((choice) => choice.scopes)) : requested;
  const empty = partial && !approved;

  function setChecked(label: string, checked: boolean) {
    setSelection((current) => {
      const previous = current?.query === oauthQuery ? current.excluded : [];
      return { query: oauthQuery, excluded: checked ? previous.filter((item) => item !== label) : [...previous, label] };
    });
  }

  return {
    requested, approved, choices, partial, empty, setChecked,
    cannotApprove: oauthQuery === null || (profileId !== null && profile?.id !== profileId) || empty,
    hintId: empty ? "consent-permission-hint" : undefined,
  };
}
