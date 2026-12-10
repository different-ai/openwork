const permissions = [
  { scopes: ["openid", "profile", "email"], label: "See your name and email" },
  { scopes: ["mcp:read"], label: "Find and read what is in this workspace" },
  { scopes: ["mcp:write"], label: "Use your connected tools, including actions that create, change, or delete data" },
  { scopes: ["offline_access"], label: "Stay connected until you remove it" },
];

function requestedScopes(scope: string) {
  return [...new Set(scope.split(/\s+/).filter(Boolean))];
}

export function consentScopeChoices(scope: string) {
  const requested = requestedScopes(scope);
  return permissions.flatMap(({ scopes, label }) => {
    const matches = requested.filter((item) => scopes.includes(item));
    return matches.length ? [{ label, scopes: matches }] : [];
  });
}

export function mcpPermissionLines(scope: string) {
  return consentScopeChoices(scope).map((choice) => choice.label);
}

export function selectedConsentScope(requested: string, checked: readonly string[]) {
  return requestedScopes(requested).filter((scope) => checked.includes(scope)).join(" ");
}
