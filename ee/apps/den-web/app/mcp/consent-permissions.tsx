import { SetupCanList, SetupLine, SetupTechnicalDetails } from "../(den)/_components/setup-frame-parts";
import { DenCheckbox } from "../(den)/_components/ui/checkbox";
import type { McpRedirectDescription } from "./client-identity-model";
import { mcpPermissionLines } from "./consent-scope-choices";
import type { useConsentScopeSelection } from "./use-consent-scope-selection";

const STAYS_CONNECTED = "This app stays connected until it disconnects itself or you disconnect it from Connected apps in your dashboard.";
export const CHANGE_PERMISSIONS_ERROR = "Could not change what this app can do. Nothing was authorized. Try again.";
const SIGNS_IN_AGAIN = "This app will ask you to sign in again each time its access runs out.";

export function McpConsentPermissions({ selection, actor, busy, decline }: {
  selection: ReturnType<typeof useConsentScopeSelection>; actor: string; busy: boolean; decline: "cancel" | "deny";
}) {
  if (!selection.partial) return <SetupCanList actor={actor} items={mcpPermissionLines(selection.requested)} />;
  return (
    <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0" data-testid={selection.accessControls ? "mcp-access-controls" : undefined}>
      <legend className="mb-2.5 text-[13px] font-medium text-[var(--dls-text-primary)]">{selection.accessControls ? `Choose what ${actor} can do` : `${actor} can`}</legend>
      {selection.choices.map(({ label, checked, scopes, needs }) => (
        <label key={scopes[0]} className="flex items-start gap-2.5 text-[13px] leading-5 text-[var(--dls-text-primary)]">
          <DenCheckbox className="mt-0.5" aria-label={label} checked={checked} disabled={busy || needs !== undefined} onCheckedChange={(value) => selection.setChecked(scopes[0], value)} />
          <span className="flex min-w-0 flex-col">
            <span className={needs ? "text-[var(--dls-text-secondary)]" : undefined}>{label}</span>
            {needs ? <span className="text-[var(--dls-text-secondary)]">Needs “{needs}”.</span> : null}
          </span>
        </label>
      ))}
      <SetupLine muted>{!selection.accessControls || selection.staysConnected ? STAYS_CONNECTED : SIGNS_IN_AGAIN}</SetupLine>
      {selection.empty ? <p id={selection.hintId} role="status" className="m-0 text-[13px] text-[var(--dls-text-secondary)]">Choose at least one permission or {decline === "cancel" ? "cancel" : "deny this request"}.</p> : null}
    </fieldset>
  );
}

export function McpTechnicalDetails({ scope, clientId, redirect }: { scope: string; clientId: string | null; redirect?: McpRedirectDescription | null }) {
  return (
    <SetupTechnicalDetails>
      <span>Permissions: {scope || "none requested"}</span>
      {clientId ? <span>App ID: {clientId}</span> : null}
      {redirect ? <span>Full return address: <span dir="ltr" data-testid="mcp-redirect-url">{redirect.url}</span></span> : null}
    </SetupTechnicalDetails>
  );
}
