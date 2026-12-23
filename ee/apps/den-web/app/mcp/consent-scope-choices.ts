const READ_SCOPE = "mcp:read";
const WRITE_SCOPE = "mcp:write";
const OFFLINE_SCOPE = "offline_access";
const READ_LABEL = "Find and read what is in this workspace";

const permissions = [
  { scopes: ["openid", "profile", "email"], label: "See your name and email" },
  { scopes: [READ_SCOPE], label: READ_LABEL },
  { scopes: [WRITE_SCOPE], label: "Use your connected tools, including actions that create, change, or delete data" },
  { scopes: ["library:read"], label: "Read your team's skills and saved workflow results" },
  { scopes: [OFFLINE_SCOPE], label: "Stay connected until you remove it" },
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

export type ConsentScopeChoice = { label: string; scopes: string[]; checked: boolean; needs?: string };

export function consentSelection(scope: string | null, partial: boolean, excluded: readonly string[], accessControls = false) {
  const requested = scope ?? (partial ? "" : "openid profile email mcp:read");
  const asked = requestedScopes(requested);
  const writeNeedsRead = accessControls && asked.includes(READ_SCOPE) && excluded.includes(READ_SCOPE);
  const choices: ConsentScopeChoice[] = partial ? consentScopeChoices(requested).map((choice) => {
    const needsRead = writeNeedsRead && choice.scopes[0] === WRITE_SCOPE;
    return { ...choice, checked: !needsRead && !excluded.includes(choice.scopes[0]), ...(needsRead ? { needs: READ_LABEL } : {}) };
  }) : [];
  const approved = partial ? selectedConsentScope(requested, choices.filter((choice) => choice.checked).flatMap((choice) => choice.scopes)) : requested;
  return {
    requested, approved, choices, partial, empty: partial && approved === "",
    accessControls: partial && accessControls,
    narrowed: partial && requestedScopes(approved).length < asked.length,
    staysConnected: requestedScopes(approved).includes(OFFLINE_SCOPE),
  };
}

export function grantExceedsApproval(granted: readonly string[], approved: string) {
  const kept = new Set(requestedScopes(approved));
  return granted.some((scope) => !kept.has(scope));
}
