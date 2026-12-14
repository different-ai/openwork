"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Check, Globe, Plus, RefreshCw, User, Users } from "lucide-react";
import type { GatewayAccessGrantWrite } from "@openwork/types/den/gateway";
import { createAuditOperationContext } from "@openwork/types/den/audit";
import { DenBrandMark } from "../../_components/ui/brand-mark";
import { liteLlmOidcSetupSteps, liteLlmOidcSetupSummary } from "./litellm-oidc-setup";
import { SetupChecks } from "./setup-checks";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { DenCombobox } from "../../_components/ui/combobox";
import { DenInput } from "../../_components/ui/input";
import { DenSecretInput } from "../../_components/ui/secret-input";
import { DenNotice } from "../../_components/ui/notice";
import { DenSegmented } from "../../_components/ui/segmented";
import { DenStickyActionBar } from "../../_components/ui/sticky-action-bar";
import { DenSwitch } from "../../_components/ui/switch";
import { DenTextarea } from "../../_components/ui/textarea";
import { getAiGatewayProviderRoute, getAiGatewayProvidersRoute, getNewAiGatewayProviderRoute, orgFeatureEnabled } from "../../_lib/den-org";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { deleteGatewayResource, deleteInferenceProvider, saveGatewayResource, useOrgInferenceProviders } from "./inference-provider-data";
import { ProviderRemovalUsageLimits, useProviderRemovalUsageLimits } from "./provider-removal-usage-limits";
import type { DenInferenceProviderDetails } from "./inference-provider-request";
import {
  EMPTY_LITELLM_ENTRA, EMPTY_LITELLM_OIDC, LITELLM_DOC_URL, LITELLM_ENTRA_DOC_URL, LITELLM_OIDC_DOC_URL, buildLiteLlmEntraUpdateBody, buildLiteLlmOidcUpdateBody, createLiteLlmProvider, isLiteLlmSignInMode, liteLlmOidcError, liteLlmOidcUpdateSignsPeopleOut, loadLiteLlmOidcPrefill, updateLiteLlmOidc, type LiteLlmOidcInput, liteLlmAccessGroupId, liteLlmAccessTitle,
  liteLlmAttentionLabel, liteLlmCreateError, liteLlmEntraError, liteLlmEntraUpdateSignsPeopleOut, liteLlmIssueStrategyLabel, liteLlmKeyLabel,
  liteLlmMirrorFallbackLabel, liteLlmModeLabel, liteLlmModeOptions, liteLlmSpendLabel, liteLlmStatusMode, liteLlmSyncSummary, liteLlmSyncedLabel, replaceLiteLlmKey, syncLiteLlmProvider,
  updateLiteLlmEntra, updateLiteLlmIssue, type LiteLlmEntraInput, type LiteLlmIssueStrategy, type LiteLlmMirrorFallback, type LiteLlmMode,
} from "./litellm-provider-data";

const CARD = "rounded-[12px] border border-gray-100 bg-white p-4";
const CARD_TITLE = "text-[13px] font-medium text-gray-900";
const LABEL = "mt-3 block text-[12px] font-medium text-gray-700";
const ROW = "flex min-h-10 items-center gap-3 py-2 text-[13px]";
const MONO = "mt-1.5 font-mono text-[12px]";

export type Audience = GatewayAccessGrantWrite["audience"];
export type AccessValue = { allMembers: boolean; memberIds: string[]; teamIds: string[] };

function Mark({ size = "md" }: { size?: "sm" | "md" }) {
  return <DenBrandMark name="LiteLLM" serviceUrl={LITELLM_DOC_URL} className={size === "sm" ? "h-7 w-7 rounded-[7px]" : "h-8 w-8 rounded-[8px]"} imageClassName={size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} />;
}

export function AccessList({ title, value, onAdd, onRemove, onEveryone, busy, idPrefix = "litellm" }: {
  title: string; value: AccessValue; busy: boolean; idPrefix?: string;
  onAdd: (audience: Audience) => void; onRemove: (audience: Audience) => void; onEveryone: (checked: boolean) => void;
}) {
  const { orgContext } = useOrgDashboard();
  const [adding, setAdding] = useState<"person" | "team" | null>(null);
  const teams = orgContext?.teams ?? [];
  const members = orgContext?.members ?? [];
  const teamOptions = teams.filter((team) => !value.teamIds.includes(team.id)).map((team) => ({ value: team.id, label: team.name, description: `${team.memberIds.length} ${team.memberIds.length === 1 ? "member" : "members"}` }));
  const memberOptions = members.filter((member) => !value.memberIds.includes(member.id)).map((member) => ({ value: member.id, label: member.user.name, description: member.user.email }));
  return (
    <section className={`${CARD} mt-3`} aria-labelledby={`${idPrefix}-access-heading`}>
      <h2 id={`${idPrefix}-access-heading`} className={CARD_TITLE}>{title}</h2>
      <div className={`${ROW} mt-1`}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500"><Globe className="h-4 w-4" aria-hidden="true" strokeWidth={1.5} /></span>
        <span className="min-w-0 flex-1 font-medium text-gray-900">Everyone in the organization</span>
        <DenSwitch checked={value.allMembers} disabled={busy} aria-label="Everyone in the organization" testId={`${idPrefix}-access-everyone`} onChange={onEveryone} />
      </div>
      {!value.allMembers && (value.teamIds.length || value.memberIds.length) ? (
        <ul className="divide-y divide-gray-100 border-t border-gray-100">
          {value.teamIds.map((teamId) => {
            const team = teams.find((entry) => entry.id === teamId);
            return (
              <li key={teamId} className={ROW} data-testid={`${idPrefix}-access-row`}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500"><Users className="h-4 w-4" aria-hidden="true" strokeWidth={1.5} /></span>
                <span className="min-w-0 flex-1 text-gray-900">{team?.name ?? "Team"}</span>
                <DenButton size="sm" variant="ghost" disabled={busy} onClick={() => onRemove({ type: "team", teamId })}>Remove</DenButton>
              </li>
            );
          })}
          {value.memberIds.map((memberId) => {
            const member = members.find((entry) => entry.id === memberId);
            return (
              <li key={memberId} className={ROW} data-testid={`${idPrefix}-access-row`}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500"><User className="h-4 w-4" aria-hidden="true" strokeWidth={1.5} /></span>
                <span className="min-w-0 flex-1"><span className="block text-gray-900">{member?.user.name ?? "Person"}</span><span className="block text-[12px] text-gray-500">{member?.user.email ?? ""}</span></span>
                <DenButton size="sm" variant="ghost" disabled={busy} onClick={() => onRemove({ type: "member", memberId })}>Remove</DenButton>
              </li>
            );
          })}
        </ul>
      ) : null}
      {!value.allMembers ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <DenButton size="xs" variant="secondary" icon={Plus} disabled={busy} onClick={() => setAdding(adding === "person" ? null : "person")}>Add person</DenButton>
          <DenButton size="xs" variant="secondary" icon={Plus} disabled={busy} onClick={() => setAdding(adding === "team" ? null : "team")}>Add team</DenButton>
          {adding ? (
            <div className="w-[280px]">
              <DenCombobox ariaLabel={adding === "team" ? "Team" : "Person"} value="" options={adding === "team" ? teamOptions : memberOptions}
                placeholder={adding === "team" ? "Choose a team…" : "Choose a person…"} searchPlaceholder={adding === "team" ? "Search teams" : "Search people"} emptyLabel={adding === "team" ? "No teams to add" : "No people to add"}
                onChange={(id) => { onAdd(adding === "team" ? { type: "team", teamId: id } : { type: "member", memberId: id }); setAdding(null); }} />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function addAudience(value: AccessValue, audience: Audience): AccessValue {
  if (audience.type === "organization") return { allMembers: true, memberIds: [], teamIds: [] };
  return audience.type === "team" ? { ...value, teamIds: [...new Set([...value.teamIds, audience.teamId])] } : { ...value, memberIds: [...new Set([...value.memberIds, audience.memberId])] };
}
export function removeAudience(value: AccessValue, audience: Audience): AccessValue {
  if (audience.type === "organization") return { ...value, allMembers: false };
  return audience.type === "team" ? { ...value, teamIds: value.teamIds.filter((id) => id !== audience.teamId) } : { ...value, memberIds: value.memberIds.filter((id) => id !== audience.memberId) };
}

function LiteLlmEntraFields({ value, onChange, disabled = false, secretSaved = false }: {
  value: LiteLlmEntraInput; onChange: (value: LiteLlmEntraInput) => void; disabled?: boolean; secretSaved?: boolean;
}) {
  return (
    <>
      <label className={LABEL}>Directory (tenant) ID
        <DenInput className={MONO} value={value.tenantId} disabled={disabled} onChange={(event) => onChange({ ...value, tenantId: event.target.value })} placeholder="00000000-0000-0000-0000-000000000000" data-testid="litellm-entra-tenant-id" autoComplete="off" />
      </label>
      <label className={LABEL}>Application (client) ID
        <DenInput className={MONO} value={value.clientId} disabled={disabled} onChange={(event) => onChange({ ...value, clientId: event.target.value })} data-testid="litellm-entra-client-id" autoComplete="off" />
      </label>
      <label className={LABEL}>Client secret
        <DenSecretInput className={MONO} value={value.clientSecret} disabled={disabled} onChange={(clientSecret) => onChange({ ...value, clientSecret })} saved={secretSaved} data-testid="litellm-entra-client-secret" replaceTestId="litellm-entra-client-secret-replace" autoComplete="new-password" />
      </label>
      <label className={LABEL}>API scope
        <DenInput className={MONO} value={value.scope} disabled={disabled} onChange={(event) => onChange({ ...value, scope: event.target.value })} placeholder="api://<application-id>/access" data-testid="litellm-entra-scope" autoComplete="off" />
      </label>
      <label className={LABEL}>Models, one per line
        <DenTextarea className={MONO} rows={4} value={value.models} disabled={disabled} onChange={(event) => onChange({ ...value, models: event.target.value })} placeholder={"gpt-4o\nclaude-sonnet-4-5"} data-testid="litellm-entra-models" spellCheck={false} />
      </label>
    </>
  );
}

function LiteLlmOidcFields({ value, onChange, disabled = false, secretSaved = false }: {
  value: LiteLlmOidcInput; onChange: (value: LiteLlmOidcInput) => void; disabled?: boolean; secretSaved?: boolean;
}) {
  return (
    <>
      <label className={LABEL}>Issuer URL
        <DenInput className={MONO} value={value.issuer} disabled={disabled} onChange={(event) => onChange({ ...value, issuer: event.target.value })} placeholder="https://example.okta.com/oauth2/default" data-testid="litellm-oidc-issuer" autoComplete="off" />
      </label>
      <label className={LABEL}>Client ID
        <DenInput className={MONO} value={value.clientId} disabled={disabled} onChange={(event) => onChange({ ...value, clientId: event.target.value })} data-testid="litellm-oidc-client-id" autoComplete="off" />
      </label>
      <label className={LABEL}>Client secret
        <DenSecretInput className={MONO} value={value.clientSecret} disabled={disabled} onChange={(clientSecret) => onChange({ ...value, clientSecret })} saved={secretSaved} data-testid="litellm-oidc-client-secret" replaceTestId="litellm-oidc-client-secret-replace" autoComplete="new-password" />
      </label>
      <label className={LABEL}>API scope
        <DenInput className={MONO} value={value.scope} disabled={disabled} onChange={(event) => onChange({ ...value, scope: event.target.value })} placeholder="litellm.access" data-testid="litellm-oidc-scope" autoComplete="off" />
      </label>
      <label className={LABEL}>Models, one per line
        <DenTextarea className={MONO} rows={4} value={value.models} disabled={disabled} onChange={(event) => onChange({ ...value, models: event.target.value })} placeholder={"gpt-4o\nclaude-sonnet-4-5"} data-testid="litellm-oidc-models" spellCheck={false} />
      </label>
    </>
  );
}

export function LiteLlmSetupScreen({ embedded = false }: { embedded?: boolean }) {
  const Heading = embedded ? "h2" : "h1";
  const router = useRouter();
  const { orgId, orgSlug, orgContext, runReauthableAction } = useOrgDashboard();
  const companySso = orgFeatureEnabled(orgContext, "ssoModelSignIn");
  const [baseUrl, setBaseUrl] = useState("");
  const [mode, setMode] = useState<LiteLlmMode>("org");
  const [entra, setEntra] = useState<LiteLlmEntraInput>(EMPTY_LITELLM_ENTRA);
  const [oidc, setOidc] = useState<LiteLlmOidcInput>(EMPTY_LITELLM_OIDC);
  const [oktaDefaultNotice, setOktaDefaultNotice] = useState(false);
  const prefillRequested = useRef(false);
  const [issueStrategy, setIssueStrategy] = useState<LiteLlmIssueStrategy>("per_team");
  const [mirrorFallback, setMirrorFallback] = useState<LiteLlmMirrorFallback>("per_team");
  const [apiKey, setApiKey] = useState("");
  const [access, setAccess] = useState<AccessValue>({ allMembers: true, memberIds: [], teamIds: [] });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect() {
    const input = { name: "LiteLLM", baseUrl, mode, apiKey, access, issueStrategy, mirrorFallback, entra, oidc };
    const invalid = liteLlmCreateError(input);
    if (invalid) return setError(invalid);
    setError(null);
    setSaving(true);
    try {
      await runReauthableAction("create-litellm-provider", async () => {
        const { provider } = await createLiteLlmProvider(input, createAuditOperationContext());
        router.push(getAiGatewayProviderRoute(orgSlug, provider.id));
        router.refresh();
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not connect LiteLLM.");
    } finally { setSaving(false); }
  }

  function chooseMode(next: LiteLlmMode) {
    setMode(next);
    setApiKey("");
    if (next !== "oidc" || prefillRequested.current || !orgId) return;
    prefillRequested.current = true;
    void loadLiteLlmOidcPrefill(orgId).then((prefill) => {
      if (!prefill) return;
      setOidc((current) => current.issuer || current.clientId ? current : { ...current, issuer: prefill.issuer, clientId: prefill.clientId });
      setOktaDefaultNotice(prefill.oktaDefault);
    });
  }

  return (
    <div className={embedded ? "pb-28" : "mx-auto max-w-[860px] px-6 py-6 pb-28"}>
      <nav className="text-[12px] text-gray-500" aria-label="Breadcrumb">
        <Link href={getAiGatewayProvidersRoute(orgSlug)} className="hover:text-gray-900">AI Providers</Link>
        <span className="mx-1.5 text-gray-300">/</span><Link href={getNewAiGatewayProviderRoute(orgSlug)} className="hover:text-gray-900">Add a provider</Link>
        <span className="mx-1.5 text-gray-300">/</span><span className="text-gray-900">LiteLLM</span>
      </nav>
      <div className="mt-3 flex items-center gap-3">
        <Mark />
        <Heading className="text-[20px] font-medium tracking-[-0.02em] text-gray-900" data-testid="gateway-provider-title">Add LiteLLM</Heading>
      </div>
      {error ? <DenNotice tone="error" message={error} className="mt-4" /> : null}

      <section className={`${CARD} mt-5`} aria-labelledby="litellm-connection-heading">
        <h2 id="litellm-connection-heading" className={CARD_TITLE}>Connection</h2>
        <label className={LABEL}>Proxy URL
          <DenInput className="mt-1.5 font-mono text-[12px]" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://litellm.example.com" data-testid="litellm-base-url" autoComplete="off" />
        </label>
        <DenSegmented<LiteLlmMode> className="mt-3" aria-label="Authentication" value={mode} options={liteLlmModeOptions({ companySso })}
          onChange={chooseMode} />
        {mode === "issued" ? (
          <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
            <span className="flex items-center gap-2 text-[12px] text-gray-700">Keys
              <DenSegmented<LiteLlmIssueStrategy> aria-label="How keys are created" value={issueStrategy} options={[
                { value: "per_team", label: liteLlmIssueStrategyLabel("per_team") },
                { value: "mirror", label: liteLlmIssueStrategyLabel("mirror") },
              ]} onChange={setIssueStrategy} />
            </span>
            {issueStrategy === "mirror" ? (
              <span className="flex items-center gap-2 text-[12px] text-gray-700">No key to copy
                <DenSegmented<LiteLlmMirrorFallback> aria-label="No key to copy" value={mirrorFallback} options={[
                  { value: "per_team", label: liteLlmMirrorFallbackLabel("per_team") },
                  { value: "error", label: liteLlmMirrorFallbackLabel("error") },
                ]} onChange={setMirrorFallback} />
              </span>
            ) : null}
          </div>
        ) : null}
        <p className="mt-2 text-[12px] text-gray-500" data-testid="litellm-spend-tracking">Spend tracking: {liteLlmSpendLabel({ spendTracking: mode === "org", keySource: isLiteLlmSignInMode(mode) ? mode : null })}</p>
        {mode === "entra" ? (
          <>
            <LiteLlmEntraFields value={entra} onChange={setEntra} disabled={saving} />
            <DenNotice className="mt-3" tone="neutral" message="Save this provider to get its redirect URI, then add it to your Entra app registration as a Web redirect URI before people connect." />
            <Link href={LITELLM_ENTRA_DOC_URL} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "secondary", size: "sm", className: "mt-3 w-fit" })}>Read setup instructions</Link>
          </>
        ) : mode === "oidc" ? (
          <>
            <LiteLlmOidcFields value={oidc} onChange={setOidc} disabled={saving} />
            {oktaDefaultNotice ? <DenNotice className="mt-3" tone="neutral" message="Filled in from your SSO connection, with /oauth2/default added. LiteLLM can only check tokens from an Okta authorization server you can add scopes to, not from Okta's own sign-in server." /> : null}
            <DenNotice className="mt-3" tone="neutral" message="Save this provider to get its redirect URI, then add it to the app's sign-in redirect URIs before people connect." />
            <Link href={LITELLM_OIDC_DOC_URL} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "secondary", size: "sm", className: "mt-3 w-fit" })}>Read setup instructions</Link>
          </>
        ) : (
          <label className={LABEL}>{liteLlmKeyLabel(mode)}
            <DenSecretInput className="mt-1.5 font-mono text-[12px]" value={apiKey} onChange={setApiKey} placeholder="sk-…" data-testid="litellm-api-key" autoComplete="new-password" />
          </label>
        )}
      </section>

      <AccessList title={liteLlmAccessTitle(mode)} value={access} busy={saving}
        onEveryone={(checked) => setAccess(checked ? { allMembers: true, memberIds: [], teamIds: [] } : { allMembers: false, memberIds: [], teamIds: [] })}
        onAdd={(audience) => setAccess((current) => addAudience({ ...current, allMembers: false }, audience))}
        onRemove={(audience) => setAccess((current) => removeAudience(current, audience))} />

      <DenStickyActionBar summary={<span>{liteLlmModeLabel(mode)} · {access.allMembers ? "everyone" : `${access.teamIds.length + access.memberIds.length} teams or people`}</span>}>
        <Link href={getAiGatewayProvidersRoute(orgSlug)} className={buttonVariants({ variant: "secondary" })}>Cancel</Link>
        <DenButton data-testid="litellm-connect" loading={saving} onClick={() => void connect()}>Connect LiteLLM</DenButton>
      </DenStickyActionBar>
    </div>
  );
}

export function LiteLlmProviderScreen({ provider, reload, embedded = false }: { provider: DenInferenceProviderDetails; reload: () => Promise<void>; embedded?: boolean }) {
  const Heading = embedded ? "h2" : "h1";
  const router = useRouter();
  const { orgId, orgSlug, runReauthableAction, reauthDialogOpen } = useOrgDashboard();
  const status = provider.litellm;
  const uiMode: LiteLlmMode = status ? liteLlmStatusMode(status) : "org";
  const entraMode = uiMode === "entra";
  const signInMode = isLiteLlmSignInMode(uiMode);
  const [busy, setBusy] = useState<"sync" | "key" | "access" | "issue" | "entra" | "oidc" | "remove" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const cancelDeleteRef = useRef<HTMLButtonElement | null>(null);
  const { inferenceProviders } = useOrgInferenceProviders(orgId);
  const removalLimits = useProviderRemovalUsageLimits({ orgId, providerId: provider.id, open: confirmDelete, providers: inferenceProviders });
  const accessGroupId = liteLlmAccessGroupId(provider);
  const set = provider.credentialSets[0] ?? null;
  const grants = provider.accessGrants.filter((grant) => grant.modelGroupId === accessGroupId && grant.credentialSetId === set?.id);
  const access: AccessValue = {
    allMembers: grants.some((grant) => grant.audience.type === "organization"),
    teamIds: grants.flatMap((grant) => grant.audience.type === "team" ? [grant.audience.teamId] : []),
    memberIds: grants.flatMap((grant) => grant.audience.type === "member" ? [grant.audience.memberId] : []),
  };
  const modelGroups = provider.modelGroups.filter((group) => group.id !== accessGroupId || uiMode === "org" || signInMode);
  const savedEntra: LiteLlmEntraInput = {
    tenantId: set?.oauthTenantId ?? "", clientId: set?.oauthClientId ?? "", clientSecret: "", scope: status?.entraScope ?? "",
    models: provider.catalogModels.map((model) => model.id).join("\n"),
  };
  const [entraDraft, setEntraDraft] = useState<LiteLlmEntraInput | null>(null);
  const [signOutAcknowledged, setSignOutAcknowledged] = useState(false);
  const [callbackCopied, setCallbackCopied] = useState(false);
  const entra = entraDraft ?? savedEntra;
  const entraChanges = entraDraft ? buildLiteLlmEntraUpdateBody(savedEntra, entraDraft) : null;
  const entraSignsPeopleOut = entraChanges ? liteLlmEntraUpdateSignsPeopleOut(entraChanges) : false;
  const savedOidc: LiteLlmOidcInput = {
    issuer: status?.oidcIssuer ?? "", clientId: set?.oauthClientId ?? "", clientSecret: "", scope: status?.oidcScope ?? "",
    models: provider.catalogModels.map((model) => model.id).join("\n"),
  };
  const [oidcDraft, setOidcDraft] = useState<LiteLlmOidcInput | null>(null);
  const oidc = oidcDraft ?? savedOidc;
  const oidcChanges = oidcDraft ? buildLiteLlmOidcUpdateBody(savedOidc, oidcDraft) : null;
  const oidcSignsPeopleOut = oidcChanges ? liteLlmOidcUpdateSignsPeopleOut(oidcChanges) : false;
  const oidcSetup = uiMode === "oidc" && status ? liteLlmOidcSetupSteps({
    issuer: status.oidcIssuer ?? "",
    callbackUrl: provider.oauthCallbackUrl ?? null,
    clientIdSaved: Boolean(set?.oauthClientId),
    secretSaved: set?.hasOauthClientSecret === true,
    scope: status.oidcScope ?? "",
    modelCount: provider.catalogModels.length,
    hasAccess: grants.length > 0,
    signedInCount: status.connectedMemberCount,
    check: status.signInCheck ?? null,
  }) : null;
  const [refreshing, setRefreshing] = useState(false);
  const refreshSetup = async () => {
    setRefreshing(true);
    setError(null);
    try { await reload(); } catch { setError("Could not refresh. Try again."); } finally { setRefreshing(false); }
  };
  const copyCallback = () => {
    const callback = provider.oauthCallbackUrl;
    if (!callback) return;
    if (!navigator.clipboard) { setError("Clipboard access is unavailable. Select and copy the redirect URI manually."); return; }
    void navigator.clipboard.writeText(callback).then(() => setCallbackCopied(true)).catch(() => setError("Could not copy the redirect URI. Select and copy it manually."));
  };

  async function run(kind: "sync" | "key" | "access" | "issue" | "entra" | "oidc", label: string, action: () => Promise<string | null>) {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      await runReauthableAction(label, async () => {
        const message = await action();
        await reload();
        setNotice(message);
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Something went wrong. Try again.");
      await reload().catch(() => undefined);
    } finally { setBusy(null); }
  }

  const sync = () => run("sync", "sync-litellm-provider", async () => liteLlmSyncSummary((await syncLiteLlmProvider(provider.id, createAuditOperationContext())).sync));
  const saveKey = () => {
    if (!apiKey.trim()) return setError(`Paste the new ${status ? liteLlmKeyLabel(status.mode).toLowerCase() : "key"}.`);
    return run("key", "replace-litellm-key", async () => {
      const result = await replaceLiteLlmKey(provider.id, apiKey, createAuditOperationContext());
      setApiKey("");
      setReplacing(false);
      return `Key replaced. ${liteLlmSyncSummary(result.sync)}`;
    });
  };
  const changeIssue = (input: { issueStrategy?: LiteLlmIssueStrategy; mirrorFallback?: LiteLlmMirrorFallback }) =>
    run("issue", "update-litellm-key-creation", async () => `Key creation updated. ${liteLlmSyncSummary((await updateLiteLlmIssue(provider.id, input, createAuditOperationContext())).sync)}`);
  const saveEntra = () => {
    if (!entraChanges) return undefined;
    const invalid = liteLlmEntraError(entra, set?.hasOauthClientSecret === true);
    if (invalid) return setError(invalid);
    if (entraSignsPeopleOut && !signOutAcknowledged) return setError("Confirm that people will sign in with Microsoft again before saving this change.");
    return run("entra", "update-litellm-microsoft-sign-in", async () => {
      await updateLiteLlmEntra(provider.id, entraChanges, createAuditOperationContext());
      setEntraDraft(null);
      setSignOutAcknowledged(false);
      return entraSignsPeopleOut ? "Saved. People sign in with Microsoft again." : "Saved.";
    });
  };
  const saveOidc = () => {
    if (!oidcChanges) return undefined;
    const invalid = liteLlmOidcError(oidc, set?.hasOauthClientSecret === true);
    if (invalid) return setError(invalid);
    if (oidcSignsPeopleOut && !signOutAcknowledged) return setError("Confirm that people will sign in with company SSO again before saving this change.");
    return run("oidc", "update-litellm-company-sign-in", async () => {
      await updateLiteLlmOidc(provider.id, oidcChanges, createAuditOperationContext());
      setOidcDraft(null);
      setSignOutAcknowledged(false);
      return oidcSignsPeopleOut ? "Saved. People sign in with company SSO again." : "Saved.";
    });
  };
  const addGrant = (audience: Audience) => run("access", "add-litellm-access", async () => {
    if (!accessGroupId || !set) throw new Error(signInMode ? "Add a model before granting access." : "Sync LiteLLM before granting access.");
    const context = createAuditOperationContext();
    await saveGatewayResource(provider.id, null, { resource: "access-grants", body: { audience, modelGroupId: accessGroupId, credentialSetId: set.id } }, context);
    if (audience.type === "organization") for (const grant of grants) if (grant.audience.type !== "organization") await deleteGatewayResource(provider.id, "access-grants", grant.id, context);
    return null;
  });
  const removeGrant = (audience: Audience) => run("access", "remove-litellm-access", async () => {
    const grant = grants.find((entry) => JSON.stringify(entry.audience) === JSON.stringify(audience));
    if (grant) await deleteGatewayResource(provider.id, "access-grants", grant.id, createAuditOperationContext());
    return null;
  });

  async function remove() {
    setBusy("remove");
    setError(null);
    try {
      await runReauthableAction("delete-inference-provider", async () => {
        await deleteInferenceProvider(provider.id, createAuditOperationContext(), removalLimits.requestChoice());
        setConfirmDelete(false);
        router.push(getAiGatewayProvidersRoute(orgSlug));
        router.refresh();
      });
    } catch (cause) {
      if (removalLimits.handleRemoveError(cause)) return;
      setError(cause instanceof Error ? cause.message : "Could not remove the provider.");
    } finally { setBusy(null); }
  }

  return (
    <div className={embedded ? "pb-28" : "mx-auto max-w-[860px] px-6 py-6 pb-28"}>
      <nav className="text-[12px] text-gray-500" aria-label="Breadcrumb">
        <Link href={getAiGatewayProvidersRoute(orgSlug)} className="hover:text-gray-900">AI Providers</Link>
        <span className="mx-1.5 text-gray-300">/</span><span className="text-gray-900">{provider.name}</span>
      </nav>
      <div className="mt-3 flex items-center gap-3">
        <Mark />
        <Heading className="min-w-0 flex-1 truncate text-[20px] font-medium tracking-[-0.02em] text-gray-900" data-testid="gateway-provider-title">{provider.name}</Heading>
        {signInMode ? null : <DenButton icon={RefreshCw} loading={busy === "sync"} disabled={busy !== null && busy !== "sync"} onClick={() => void sync()} data-testid="litellm-sync">Sync models</DenButton>}
      </div>
      {error ? <DenNotice tone="error" message={error} className="mt-4" /> : null}
      {!error && status?.lastSyncError ? <DenNotice tone="error" message={`Last sync failed: ${status.lastSyncError} Fix the key or URL, then sync again.`} className="mt-4" /> : null}
      {notice ? <DenNotice tone="info" message={notice} className="mt-4" /> : null}

      {status ? (
        <section className={`${CARD} mt-5`} aria-labelledby="litellm-status-heading">
          <h2 id="litellm-status-heading" className="sr-only">Status</h2>
          <dl className="divide-y divide-gray-100" data-testid="litellm-status">
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Proxy</dt><dd className="min-w-0 flex-1 truncate font-mono text-[12px] text-gray-900">{status.baseUrl ?? "Not set"}</dd></div>
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">{signInMode ? "Sign-in" : "Keys"}</dt><dd className="flex-1 text-gray-900">{liteLlmModeLabel(uiMode)}</dd></div>
            {uiMode === "issued" && status.issueStrategy ? (
              <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Each person gets</dt><dd className="flex-1">
                <DenSegmented<LiteLlmIssueStrategy> aria-label="How keys are created" value={status.issueStrategy} options={[
                  { value: "per_team", label: liteLlmIssueStrategyLabel("per_team"), disabled: busy !== null },
                  { value: "mirror", label: liteLlmIssueStrategyLabel("mirror"), disabled: busy !== null },
                ]} onChange={(issueStrategy) => void changeIssue({ issueStrategy })} />
              </dd></div>
            ) : null}
            {uiMode === "issued" && status.issueStrategy === "mirror" && status.mirrorFallback ? (
              <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">No key to copy</dt><dd className="flex-1">
                <DenSegmented<LiteLlmMirrorFallback> aria-label="No key to copy" value={status.mirrorFallback} options={[
                  { value: "per_team", label: liteLlmMirrorFallbackLabel("per_team"), disabled: busy !== null },
                  { value: "error", label: liteLlmMirrorFallbackLabel("error"), disabled: busy !== null },
                ]} onChange={(mirrorFallback) => void changeIssue({ mirrorFallback })} />
              </dd></div>
            ) : null}
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Spend tracking</dt><dd className="flex-1 text-gray-900" data-testid="litellm-spend-tracking">{liteLlmSpendLabel(status)}</dd></div>
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Models</dt><dd className="flex-1 text-gray-900">{status.modelCount}</dd></div>
            {status.mode === "member" && !signInMode ? <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">LiteLLM teams</dt><dd className="flex-1 text-gray-900">{status.teamCount}</dd></div> : null}
            {uiMode === "member" ? <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">People connected</dt><dd className="flex-1 text-gray-900">{status.connectedMemberCount}</dd></div> : null}
            {signInMode ? <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">People signed in</dt><dd className="flex-1 text-gray-900" data-testid={entraMode ? "litellm-entra-signed-in" : "litellm-oidc-signed-in"}>{status.connectedMemberCount}</dd></div> : null}
            {uiMode === "issued" ? <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">People with keys</dt><dd className="flex-1 text-gray-900" data-testid="litellm-issued-count">{status.issuedMemberCount}</dd></div> : null}
            {signInMode ? null : <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Last sync</dt><dd className="flex-1 text-gray-900">{liteLlmSyncedLabel(status.lastSyncedAt)}</dd></div>}
            {signInMode ? null : <div className={ROW}>
              <dt className="w-40 shrink-0 text-gray-500">{liteLlmKeyLabel(status.mode)}</dt>
              <dd className="flex min-w-0 flex-1 items-center gap-2">
                {replacing ? (
                  <>
                    <span className="min-w-0 flex-1"><DenSecretInput className="font-mono text-[12px]" value={apiKey} onChange={setApiKey} placeholder="sk-…" autoComplete="new-password" aria-label={`New ${liteLlmKeyLabel(status.mode).toLowerCase()}`} data-testid="litellm-replace-key-input" /></span>
                    <DenButton size="sm" variant="ghost" disabled={busy === "key"} onClick={() => { setReplacing(false); setApiKey(""); }}>Keep saved key</DenButton>
                    <DenButton size="sm" loading={busy === "key"} onClick={() => void saveKey()} data-testid="litellm-save-key">Save key</DenButton>
                  </>
                ) : (
                  <>
                    <span className="flex flex-1 items-center gap-1.5 text-gray-900">{status.hasSyncKey ? <><Check className="h-4 w-4 text-emerald-600" aria-hidden="true" strokeWidth={1.5} />Saved</> : "Missing"}</span>
                    <DenButton size="sm" variant="secondary" disabled={busy !== null} onClick={() => setReplacing(true)} data-testid="litellm-replace-key">Replace key</DenButton>
                  </>
                )}
              </dd>
            </div>}
          </dl>
        </section>
      ) : <DenNotice tone="error" className="mt-5" message="This LiteLLM provider has no sync state. Sync models to repair it." />}

      {entraMode ? (
        <section className={`${CARD} mt-3`} aria-labelledby="litellm-entra-heading">
          <h2 id="litellm-entra-heading" className={CARD_TITLE}>Microsoft sign-in</h2>
          {provider.oauthCallbackUrl ? (
            <div className={`${ROW} mt-1 border-b border-gray-100`}>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className="text-[12px] font-medium text-gray-700">Redirect URI</span><code className="break-all font-mono text-[12px] text-gray-900" data-testid="litellm-entra-redirect-uri">{provider.oauthCallbackUrl}</code></span>
              <DenButton size="sm" variant="secondary" onClick={copyCallback}>{callbackCopied ? "Copied" : "Copy redirect URI"}</DenButton>
            </div>
          ) : <DenNotice className="mt-3" tone="neutral" message="Redirect URI unavailable. Ask your deployment administrator to configure the public Den API origin." />}
          <LiteLlmEntraFields value={entra} secretSaved={set?.hasOauthClientSecret === true} disabled={busy !== null}
            onChange={(next) => { setEntraDraft(next); setSignOutAcknowledged(false); }} />
          {entraSignsPeopleOut ? <label className="mt-3 flex items-center gap-3 text-[13px] text-gray-900"><DenSwitch checked={signOutAcknowledged} onChange={setSignOutAcknowledged} aria-label="Confirm that people sign in again" testId="litellm-entra-confirm-sign-out" /><span>Sign everyone out on save. People sign in with Microsoft again.</span></label> : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <DenButton size="sm" loading={busy === "entra"} disabled={!entraChanges || (busy !== null && busy !== "entra")} onClick={() => void saveEntra()} data-testid="litellm-entra-save">Save changes</DenButton>
            {entraDraft ? <DenButton size="sm" variant="ghost" disabled={busy !== null} onClick={() => { setEntraDraft(null); setSignOutAcknowledged(false); setError(null); }}>Discard changes</DenButton> : null}
            <Link href={LITELLM_ENTRA_DOC_URL} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "secondary", size: "sm" })}>Read setup instructions</Link>
          </div>
        </section>
      ) : null}

      {oidcSetup ? (
        <section className="mt-3 flex flex-col gap-3" aria-labelledby="litellm-oidc-setup-heading" data-testid="litellm-oidc-setup">
          <div className="flex items-center gap-3">
            <h2 id="litellm-oidc-setup-heading" className={CARD_TITLE}>Setup</h2>
            <span className="ml-auto text-[12px] text-gray-500" role="status" aria-live="polite" data-testid="litellm-oidc-setup-summary">{liteLlmOidcSetupSummary(oidcSetup)}</span>
            <DenButton size="sm" variant="ghost" icon={RefreshCw} loading={refreshing} disabled={busy !== null} onClick={() => void refreshSetup()} data-testid="litellm-oidc-setup-refresh">Refresh</DenButton>
          </div>
          <SetupChecks checks={oidcSetup.map((step) => ({
            id: `litellm-oidc-${step.id}`, title: step.title, description: step.description, status: step.status,
            ...(step.offers.includes("copy-redirect-uri") && provider.oauthCallbackUrl
              ? { action: <DenButton size="sm" variant="secondary" onClick={copyCallback}>{callbackCopied ? "Copied" : "Copy redirect URI"}</DenButton> }
              : {}),
          }))} />
        </section>
      ) : null}

      {uiMode === "oidc" ? (
        <section className={`${CARD} mt-3`} aria-labelledby="litellm-oidc-heading">
          <h2 id="litellm-oidc-heading" className={CARD_TITLE}>Company SSO sign-in</h2>
          {provider.oauthCallbackUrl ? (
            <div className={`${ROW} mt-1 border-b border-gray-100`}>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className="text-[12px] font-medium text-gray-700">Redirect URI</span><code className="break-all font-mono text-[12px] text-gray-900" data-testid="litellm-oidc-redirect-uri">{provider.oauthCallbackUrl}</code></span>
              <DenButton size="sm" variant="secondary" onClick={copyCallback}>{callbackCopied ? "Copied" : "Copy redirect URI"}</DenButton>
            </div>
          ) : <DenNotice className="mt-3" tone="neutral" message="Redirect URI unavailable. Ask your deployment administrator to configure the public Den API origin." />}
          <LiteLlmOidcFields value={oidc} secretSaved={set?.hasOauthClientSecret === true} disabled={busy !== null}
            onChange={(next) => { setOidcDraft(next); setSignOutAcknowledged(false); }} />
          {oidcSignsPeopleOut ? <label className="mt-3 flex items-center gap-3 text-[13px] text-gray-900"><DenSwitch checked={signOutAcknowledged} onChange={setSignOutAcknowledged} aria-label="Confirm that people sign in again" testId="litellm-oidc-confirm-sign-out" /><span>Sign everyone out on save. People sign in with company SSO again.</span></label> : null}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <DenButton size="sm" loading={busy === "oidc"} disabled={!oidcChanges || (busy !== null && busy !== "oidc")} onClick={() => void saveOidc()} data-testid="litellm-oidc-save">Save changes</DenButton>
            {oidcDraft ? <DenButton size="sm" variant="ghost" disabled={busy !== null} onClick={() => { setOidcDraft(null); setSignOutAcknowledged(false); setError(null); }}>Discard changes</DenButton> : null}
            <Link href={LITELLM_OIDC_DOC_URL} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "secondary", size: "sm" })}>Read setup instructions</Link>
          </div>
        </section>
      ) : null}

      {uiMode === "issued" && status && status.attentionCount > 0 ? (
        <section className={`${CARD} mt-3`} aria-labelledby="litellm-attention-heading">
          <h2 id="litellm-attention-heading" className={CARD_TITLE}>No key yet</h2>
          <ul className="mt-1 divide-y divide-gray-100" data-testid="litellm-attention">
            {status.attention.map((entry) => (
              <li key={entry.memberId} className={ROW}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500"><User className="h-4 w-4" aria-hidden="true" strokeWidth={1.5} /></span>
                <span className="min-w-0 flex-1"><span className="block text-gray-900">{entry.name ?? "Person"}</span><span className="block text-[12px] text-gray-500">{entry.email ?? ""}</span></span>
                <span className="text-[12px] text-amber-700">{liteLlmAttentionLabel(entry.reason)}</span>
              </li>
            ))}
            {status.attention.length === 0
              ? <li className={`${ROW} text-[12px] text-gray-500`} data-testid="litellm-attention-hidden">{`${status.attentionCount} ${status.attentionCount === 1 ? "person" : "people"}. Names are hidden because you can't manage this provider.`}</li>
              : status.attentionCount > status.attention.length ? <li className={`${ROW} text-[12px] text-gray-500`}>{status.attentionCount - status.attention.length} more</li> : null}
          </ul>
        </section>
      ) : null}

      <AccessList title={liteLlmAccessTitle(uiMode)} value={access} busy={busy !== null}
        onEveryone={(checked) => void (checked ? addGrant({ type: "organization" }) : removeGrant({ type: "organization" }))}
        onAdd={(audience) => void addGrant(audience)} onRemove={(audience) => void removeGrant(audience)} />

      <section className={`${CARD} mt-3`} aria-labelledby="litellm-groups-heading">
        <h2 id="litellm-groups-heading" className={CARD_TITLE}>Model groups</h2>
        <ul className="mt-1 divide-y divide-gray-100" data-testid="litellm-groups">
          {modelGroups.map((group) => (
            <li key={group.id} className={ROW}>
              <span className="min-w-0 flex-1 truncate text-gray-900">{group.name}</span>
              <span className="text-[12px] text-gray-500">{group.modelIds.length} {group.modelIds.length === 1 ? "model" : "models"}</span>
            </li>
          ))}
          {!modelGroups.length ? <li className={`${ROW} text-gray-500`}>{uiMode === "member" ? "No LiteLLM teams yet. People get a group when they connect their key." : uiMode === "issued" ? "No LiteLLM teams yet. People get a group when OpenWork creates their key." : entraMode ? "No models yet. Add model names under Microsoft sign-in." : uiMode === "oidc" ? "No models yet. Add model names under Company SSO sign-in." : "No models yet. Sync models to load them."}</li> : null}
        </ul>
      </section>

      <DenStickyActionBar sticky={false} summary={<span>{status ? signInMode ? `${liteLlmModeLabel(uiMode)} · ${status.modelCount} models` : `${liteLlmModeLabel(uiMode)} · ${status.modelCount} models · ${liteLlmSyncedLabel(status.lastSyncedAt).toLowerCase()}` : provider.name}</span>}>
        <AlertDialog.Root open={confirmDelete && !reauthDialogOpen} onOpenChange={(open) => { if (busy === "remove") return; setConfirmDelete(open); if (!open) removalLimits.reset(); }}>
          <AlertDialog.Trigger disabled={busy !== null} className={buttonVariants({ variant: "secondary" })} data-testid="gateway-provider-remove">Remove</AlertDialog.Trigger>
          <AlertDialog.Portal>
            <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-gray-950/45" />
            <AlertDialog.Popup initialFocus={cancelDeleteRef} className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[16px] border border-gray-200 bg-white p-5 outline-none">
              <AlertDialog.Title className="text-[15px] font-medium text-gray-950">Remove {provider.name}?</AlertDialog.Title>
              <AlertDialog.Description className="mt-2 text-[13px] leading-5 text-gray-600">{entraMode ? "People lose these models and are signed out of Microsoft here. Your LiteLLM proxy and Entra app registration are not changed." : uiMode === "oidc" ? "People lose these models and are signed out of company SSO here. Your LiteLLM proxy and identity provider app are not changed." : "People lose these models and their saved LiteLLM keys. Your LiteLLM proxy is not changed."}</AlertDialog.Description>
              <ProviderRemovalUsageLimits providerName={provider.name} usageLimits={removalLimits.usageLimits} targets={removalLimits.targets} choice={removalLimits.choice} onChange={removalLimits.setChoice} disabled={busy === "remove"} />
              <div className="mt-5 flex justify-end gap-2">
                <AlertDialog.Close ref={cancelDeleteRef} disabled={busy === "remove"} className={buttonVariants({ variant: "secondary" })}>Cancel</AlertDialog.Close>
                <DenButton variant="destructive" loading={busy === "remove"} onClick={() => void remove()}>Remove provider</DenButton>
              </div>
            </AlertDialog.Popup>
          </AlertDialog.Portal>
        </AlertDialog.Root>
      </DenStickyActionBar>
    </div>
  );
}
