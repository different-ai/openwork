const permissions = [
  { scopes: ["openid", "profile", "email"], label: "See your name and email" },
  { scopes: ["mcp:read"], label: "Find and read what is in this workspace" },
  { scopes: ["mcp:write"], label: "Use your connected tools, including actions that create, change, or delete data" },
  { scopes: ["library:read"], label: "Read your team's skills and saved workflow results" },
  { scopes: ["offline_access"], label: "Stay connected until you remove it" },
];

function requestedScopes(scope: string) {
  return [...new Set(scope.split(/\s+/).filter(Boolean))];
}

function describedChoices(requested: string[]) {
  return permissions.flatMap(({ scopes, label }) => {
    const matches = requested.filter((item) => scopes.includes(item));
    return matches.length ? [{ label, scopes: matches }] : [];
  });
}

export function mcpPermissionLines(scope: string) {
  return describedChoices(requestedScopes(scope)).map((choice) => choice.label);
}

export function consentScopeChoices(scope: string) {
  const requested = requestedScopes(scope);
  const described = describedChoices(requested);
  const named = new Set(described.flatMap((choice) => choice.scopes));
  const order = scope.trim().split(/\s+/);
  return [...described, ...requested.flatMap((item) => named.has(item) ? [] : [{
    scopes: [item], label: `Permission ${order.indexOf(item) + 1} in Technical details`,
  }])];
}

export function selectedConsentScope(requested: string, checked: readonly string[]) {
  return requestedScopes(requested).filter((scope) => checked.includes(scope)).join(" ");
}

export function consentSelection(scope: string | null, partial: boolean, excluded: readonly string[]) {
  const requested = scope ?? (partial ? "" : "openid profile email mcp:read");
  const choices = partial ? consentScopeChoices(requested).map((choice) => ({
    ...choice, checked: !excluded.includes(choice.scopes[0]),
  })) : [];
  const approved = partial ? selectedConsentScope(requested, choices.filter((choice) => choice.checked).flatMap((choice) => choice.scopes)) : requested;
  return { requested, approved, choices, partial, empty: partial && approved === "" };
}
