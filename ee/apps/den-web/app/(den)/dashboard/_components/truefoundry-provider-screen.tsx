"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState } from "react";
import type { BudgetAuthority } from "@openwork/types/den/inference";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Check, ChevronRight, RefreshCw, User } from "lucide-react";
import { createAuditOperationContext } from "@openwork/types/den/audit";
import { DenBrandMark } from "../../_components/ui/brand-mark";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { DenCheckbox } from "../../_components/ui/checkbox";
import { DenInput } from "../../_components/ui/input";
import { DenSecretInput } from "../../_components/ui/secret-input";
import { DenNotice } from "../../_components/ui/notice";
import { DenStickyActionBar } from "../../_components/ui/sticky-action-bar";
import { DenSwitch } from "../../_components/ui/switch";
import { getAiGatewayProviderRoute, getAiGatewayProvidersRoute, getNewAiGatewayProviderRoute } from "../../_lib/den-org";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { deleteGatewayResource, deleteInferenceProvider, saveGatewayResource, useOrgInferenceProviders } from "./inference-provider-data";
import { ProviderRemovalUsageLimits, useProviderRemovalUsageLimits } from "./provider-removal-usage-limits";
import type { DenInferenceProviderDetails } from "./inference-provider-request";
import type { GatewayTrueFoundryStatus } from "@openwork/types/den/gateway";
import { AccessList, addAudience, removeAudience, type AccessValue, type Audience } from "./litellm-provider-screen";
import { liteLlmSyncedLabel } from "./litellm-provider-data";
import { UsageCostsSetting, TrueFoundryBudgetSettings } from "./truefoundry-budget-settings";
import { GatewayModelScopePicker } from "./gateway-model-scope-picker";
import {
  CREATE_MISSING_USERS_DESCRIPTION, CREATE_MISSING_USERS_LABEL, TRUEFOUNDRY_DOC_URL, TRUEFOUNDRY_TOO_MANY_TOKENS_DOCS_URL, createTrueFoundryProvider, syncTrueFoundryProvider, trueFoundryAccessGroupId,
  readTrueFoundryBudgetPresence, trueFoundryPriceStatus, trueFoundryPriceSource, trueFoundryPriceFreshness, trueFoundryPriceReason, resetTrueFoundryMemberTokens, trueFoundryAttentionLabel, trueFoundryCreateError, trueFoundryModelAccount, trueFoundryModelPickChanged, trueFoundryPickedModels, trueFoundryStatusSummary, trueFoundrySyncSummary, updateTrueFoundryBudgetAuthority, updateTrueFoundryProvider,
} from "./truefoundry-provider-data";

const CARD = "rounded-[12px] border border-gray-100 bg-white p-4";
const CARD_TITLE = "text-[13px] font-medium text-gray-900";
const LABEL = "mt-3 block text-[12px] font-medium text-gray-700";
const ROW = "flex min-h-10 items-center gap-3 py-2 text-[13px]";
const ACCESS_TITLE = "Who gets a key";

function Mark() {
  return <DenBrandMark name="TrueFoundry" serviceUrl={TRUEFOUNDRY_DOC_URL} className="h-8 w-8 rounded-[8px]" imageClassName="h-4 w-4" />;
}

export function TrueFoundrySyncFeedback({ status, notice }: { status: GatewayTrueFoundryStatus | null | undefined; notice: string | null }) {
  const selected = new Set(status ? trueFoundryPickedModels(status) : []);
  const coverage = status?.pricingCoverage?.filter(({ modelId }) => selected.has(modelId));
  const priced = coverage?.filter((entry) => entry.status === "priced").length ?? 0;
  const incomplete = coverage?.some((entry) => entry.status !== "priced");
  const showCoverage = incomplete || (status?.discoveryWarning && priced > 0 && priced === selected.size);
  if (!notice && !status?.discoveryWarning && !incomplete) return null;

  return <div className="mt-4 space-y-1 border-t border-gray-100 py-2 text-[13px] leading-5 text-gray-600">
    <div role="status" className="space-y-1">
      {showCoverage || notice ? <p>
        {showCoverage ? <><strong className="font-medium text-gray-900">{priced} of {selected.size} {selected.size === 1 ? "selected model has" : "selected models have"} an upfront price.</strong>
          {incomplete && status?.trackUsageCosts && status.budgetAuthority === "openwork"
            ? " Models without an upfront price cannot run under hard OpenWork limits." : null}</> : null}
        {notice ? <>{showCoverage ? " " : null}{notice}</> : null}
      </p> : null}
      {status?.discoveryWarning ? <p>{status.discoveryWarning}
        {incomplete ? <>{" "}<a href="#truefoundry-budget-enforcement" className="inline-block rounded-sm text-gray-900 underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--dls-text-secondary)]" onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          const target = document.getElementById("truefoundry-budget-enforcement");
          if (!target) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
          target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "nearest" });
        }}>Review provider budgets</a></> : null}
      </p> : null}
    </div>
  </div>;
}

export function TrueFoundryPricingRows({ status }: { status: GatewayTrueFoundryStatus }) {
  const coverage = status.pricingCoverage;
  if (!coverage?.length) return coverage ? null : <p className="border-t border-gray-100 py-2 text-[12px] text-gray-500">Model prices unavailable. Sync to check prices.</p>;
  const prices = new Map(coverage.map((entry) => [entry.modelId, entry]));
  const counts = { priced: 0, unpriced: 0, target_dependent: 0 };
  for (const entry of coverage) counts[entry.status]++;
  return <details className="group mt-3 border-y border-gray-100" data-testid="truefoundry-pricing-coverage">
    <summary className="flex min-h-10 cursor-pointer list-none flex-wrap items-center gap-2 py-2 text-[13px] [&::-webkit-details-marker]:hidden">
      <ChevronRight className="size-4 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
      <span className="flex-1 font-medium">Model prices</span>
      <span className="text-gray-500">{[counts.priced ? `${counts.priced} priced` : "", counts.unpriced ? `${counts.unpriced} without a price` : "", counts.target_dependent ? `${counts.target_dependent} ${counts.target_dependent === 1 ? "varies" : "vary"} by route` : ""].filter(Boolean).join(", ")}</span>
    </summary>
    <ul className="divide-y divide-gray-100 border-t border-gray-100">
      {status.availableModels.map((model) => {
        const pricing = prices.get(model.id);
        if (!pricing) return null;
        const detail = [trueFoundryPriceSource[pricing.source], trueFoundryPriceFreshness[pricing.freshness], pricing.reason ? trueFoundryPriceReason[pricing.reason] : ""].filter(Boolean).join(", ");
        return <li key={model.id} className="grid min-h-10 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-2 py-2 text-[13px] sm:grid-cols-[minmax(0,1fr)_8rem_minmax(0,1fr)]">
          <span className="min-w-0 truncate" title={model.name}>{model.name}</span>
          <span>{trueFoundryPriceStatus[pricing.status]}</span>
          {detail ? <span className="col-span-2 text-[12px] text-gray-500 sm:col-span-1">{detail}</span> : null}
        </li>;
      })}
    </ul>
  </details>;
}

export function TrueFoundryModelsCard({ status, busy, saving, onSave }: { status: GatewayTrueFoundryStatus; busy: boolean; saving: boolean; onSave: (modelIds: string[] | null) => void }) {
  const [allowAll, setAllowAll] = useState(status.selectedModelIds === null);
  const [modelIds, setModelIds] = useState(() => trueFoundryPickedModels(status));
  const [localError, setLocalError] = useState<string | null>(null);
  const models = useMemo(() => status.availableModels.map((model) => ({ id: model.id, name: model.name, source: trueFoundryModelAccount(model.id) })), [status.availableModels]);
  const changed = trueFoundryModelPickChanged(status, { allowAll, modelIds });

  function save() {
    if (!allowAll && !modelIds.length) return setLocalError("Pick at least one model, or choose all TrueFoundry models.");
    setLocalError(null);
    onSave(allowAll ? null : modelIds);
  }

  return (
    <section className={`${CARD} mt-3`} aria-labelledby="truefoundry-models-heading" data-testid="truefoundry-models">
      <h2 id="truefoundry-models-heading" className={CARD_TITLE}>Models</h2>
      {!status.availableModels.length ? <DenNotice tone="neutral" presentation="inline" className="mt-3" message="No TrueFoundry models synced yet. Sync to load them." /> : null}
      <TrueFoundryPricingRows status={status} />
      <GatewayModelScopePicker allLabel="All TrueFoundry models" allowAll={allowAll} onAllowAll={() => setAllowAll(true)} onPick={() => setAllowAll(false)}
        models={models} selected={modelIds} onSelectedChange={setModelIds} disabled={busy}
        icon={() => <DenBrandMark name="TrueFoundry" serviceUrl={TRUEFOUNDRY_DOC_URL} className="h-5 w-5 rounded-[5px]" imageClassName="h-3 w-3" />} />
      {localError ? <DenNotice tone="error" presentation="inline" className="mt-3" message={localError} /> : null}
      {changed ? (
        <div className="mt-3 flex items-center justify-end gap-2">
          <DenButton size="sm" variant="ghost" disabled={busy} onClick={() => { setAllowAll(status.selectedModelIds === null); setModelIds(trueFoundryPickedModels(status)); setLocalError(null); }}>Discard</DenButton>
          <DenButton size="sm" loading={saving} disabled={busy && !saving} onClick={save} data-testid="truefoundry-save-models">Save models</DenButton>
        </div>
      ) : null}
    </section>
  );
}

function MissingUsersSetting({ checked, disabled, onChange }: { checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="mt-3 flex items-start gap-3 border-t border-gray-100 pt-3">
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-gray-900" id="truefoundry-create-missing-users-label">{CREATE_MISSING_USERS_LABEL}</span>
        <span className="mt-0.5 block text-[12px] leading-5 text-gray-500">{CREATE_MISSING_USERS_DESCRIPTION}</span>
      </span>
      <DenSwitch checked={checked} disabled={disabled} aria-label={CREATE_MISSING_USERS_LABEL} testId="truefoundry-create-missing-users" onChange={onChange} />
    </div>
  );
}

type AttentionEntry = GatewayTrueFoundryStatus["attention"][number];

function ResetTokensDialog({ entry, busy, onCancel, onConfirm }: { entry: AttentionEntry | null; busy: boolean; onCancel: () => void; onConfirm: (entry: AttentionEntry) => void }) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const who = entry?.name ?? entry?.email ?? "this person";
  return (
    <AlertDialog.Root open={entry !== null} onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-gray-950/45" />
        <AlertDialog.Popup initialFocus={cancelRef} className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[16px] border border-gray-200 bg-white p-5 outline-none" data-testid="truefoundry-reset-tokens-dialog">
          <AlertDialog.Title className="text-[15px] font-medium text-gray-950">Reset {who}&apos;s TrueFoundry tokens?</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-[13px] leading-5 text-gray-600">
            TrueFoundry doesn&apos;t let OpenWork find only the tokens it created, so this revokes every personal access token {entry?.email ?? who} has in TrueFoundry, including ones they made for their laptop, scripts or other tools. Those stop working straight away. OpenWork then creates a new key for them.
          </AlertDialog.Description>
          <p className="mt-2 text-[13px] leading-5 text-gray-600">
            To keep their tokens, raise <span className="font-medium text-gray-900">Maximum Personal Access Token (PAT) Per User</span> in TrueFoundry › Settings › Organisation › Security instead, then sync.{" "}
            <a href={TRUEFOUNDRY_TOO_MANY_TOKENS_DOCS_URL} target="_blank" rel="noreferrer" className="text-gray-900 underline underline-offset-2">How to fix Too many tokens</a>
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <AlertDialog.Close ref={cancelRef} disabled={busy} className={buttonVariants({ variant: "secondary" })}>Cancel</AlertDialog.Close>
            <DenButton variant="destructive" loading={busy} onClick={() => { if (entry) onConfirm(entry); }} data-testid="truefoundry-reset-tokens-confirm">Revoke all and create a new key</DenButton>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export function TrueFoundrySetupScreen({ embedded = false }: { embedded?: boolean }) {
  const Heading = embedded ? "h2" : "h1";
  const router = useRouter();
  const { orgSlug, runReauthableAction } = useOrgDashboard();
  const [controlPlaneUrl, setControlPlaneUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [createMissingUsers, setCreateMissingUsers] = useState(false);
  const [trackUsageCosts, setTrackUsageCosts] = useState(false);
  const [acknowledgeOpenWorkBypass, setAcknowledgeOpenWorkBypass] = useState(false);
  const [access, setAccess] = useState<AccessValue>({ allMembers: true, memberIds: [], teamIds: [] });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function connect() {
    const input = { name: "TrueFoundry", controlPlaneUrl, apiKey, createMissingUsers, trackUsageCosts, acknowledgeOpenWorkBypass, access };
    const invalid = trueFoundryCreateError(input);
    if (invalid) return setError(invalid);
    if (!trackUsageCosts && !acknowledgeOpenWorkBypass) return setError("Confirm that OpenWork spending limits will not block this connection, or turn on cost tracking.");
    setError(null);
    setSaving(true);
    try {
      await runReauthableAction("create-truefoundry-provider", async () => {
        const { provider } = await createTrueFoundryProvider(input, createAuditOperationContext());
        router.push(getAiGatewayProviderRoute(orgSlug, provider.id));
        router.refresh();
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not connect TrueFoundry.");
    } finally { setSaving(false); }
  }

  return (
    <div className={embedded ? "pb-28" : "mx-auto max-w-[860px] px-6 py-6 pb-28"}>
      <nav className="text-[12px] text-gray-500" aria-label="Breadcrumb">
        <Link href={getAiGatewayProvidersRoute(orgSlug)} className="hover:text-gray-900">AI Providers</Link>
        <span className="mx-1.5 text-gray-500">/</span><Link href={getNewAiGatewayProviderRoute(orgSlug)} className="hover:text-gray-900">Add a provider</Link>
        <span className="mx-1.5 text-gray-500">/</span><span className="text-gray-900">TrueFoundry</span>
      </nav>
      <div className="mt-3 flex items-center gap-3">
        <Mark />
        <Heading className="text-[20px] font-medium tracking-[-0.02em] text-gray-900" data-testid="gateway-provider-title">Add TrueFoundry</Heading>
      </div>
      <p className="mt-2 text-[13px] leading-5 text-gray-600">OpenWork finds each person in TrueFoundry by their email and creates an API key for them, so TrueFoundry's teams, budgets and logs apply to each person. Nobody pastes a key.</p>
      {error ? <DenNotice tone="error" message={error} className="mt-4" /> : null}

      <section className={`${CARD} mt-5`} aria-labelledby="truefoundry-connection-heading">
        <h2 id="truefoundry-connection-heading" className={CARD_TITLE}>Connection</h2>
        <label className={LABEL}>TrueFoundry address
          <DenInput className="mt-1.5 font-mono text-[12px]" value={controlPlaneUrl} onChange={(event) => setControlPlaneUrl(event.target.value)} placeholder="https://acme.truefoundry.cloud" data-testid="truefoundry-control-plane-url" autoComplete="off" />
        </label>
        <label className={LABEL}>Admin key
          <DenSecretInput className="mt-1.5 font-mono text-[12px]" value={apiKey} onChange={setApiKey} placeholder="tfy_va_…" data-testid="truefoundry-api-key" autoComplete="new-password" />
        </label>
        <p className="mt-1.5 text-[12px] leading-5 text-gray-500">A virtual account token with the tenant admin role, from TrueFoundry › Access › Virtual Accounts. OpenWork checks it before saving and never shows it again.</p>
        <MissingUsersSetting checked={createMissingUsers} disabled={saving} onChange={setCreateMissingUsers} />
        <UsageCostsSetting checked={trackUsageCosts} disabled={saving} onChange={(checked) => { setTrackUsageCosts(checked); setAcknowledgeOpenWorkBypass(false); }} />
        {!trackUsageCosts ? <label className="mt-3 flex items-start gap-2 text-[13px] text-gray-700">
          <DenCheckbox checked={acknowledgeOpenWorkBypass} disabled={saving} onCheckedChange={(checked) => setAcknowledgeOpenWorkBypass(checked === true)} aria-label="Connect without OpenWork limits" />
          Connect without OpenWork limits
        </label> : null}
      </section>

      <AccessList idPrefix="truefoundry" title={ACCESS_TITLE} value={access} busy={saving}
        onEveryone={(checked) => setAccess(checked ? { allMembers: true, memberIds: [], teamIds: [] } : { allMembers: false, memberIds: [], teamIds: [] })}
        onAdd={(audience) => setAccess((current) => addAudience({ ...current, allMembers: false }, audience))}
        onRemove={(audience) => setAccess((current) => removeAudience(current, audience))} />

      <DenStickyActionBar summary={<span>One admin key, {access.allMembers ? "everyone" : `${access.teamIds.length + access.memberIds.length} teams or people`}</span>}>
        <Link href={getAiGatewayProvidersRoute(orgSlug)} className={buttonVariants({ variant: "secondary" })}>Cancel</Link>
        <DenButton data-testid="truefoundry-connect" loading={saving} disabled={!trackUsageCosts && !acknowledgeOpenWorkBypass} onClick={() => void connect()}>Connect TrueFoundry</DenButton>
      </DenStickyActionBar>
    </div>
  );
}

export function TrueFoundryProviderScreen({ provider, reload, embedded = false }: { provider: DenInferenceProviderDetails; reload: () => Promise<void>; embedded?: boolean }) {
  const Heading = embedded ? "h2" : "h1";
  const router = useRouter();
  const { orgId, orgSlug, runReauthableAction, reauthDialogOpen } = useOrgDashboard();
  const status = provider.truefoundry;
  const checkBudgets = useCallback((signal: AbortSignal) => readTrueFoundryBudgetPresence(provider.id, signal), [provider.id]);
  const [busy, setBusy] = useState<"sync" | "key" | "access" | "missing" | "costs" | "models" | "reset" | "remove" | null>(null);
  const [resetting, setResetting] = useState<AttentionEntry | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const cancelDeleteRef = useRef<HTMLButtonElement | null>(null);
  const { inferenceProviders } = useOrgInferenceProviders(orgId);
  const removalLimits = useProviderRemovalUsageLimits({ orgId, providerId: provider.id, open: confirmDelete, providers: inferenceProviders });
  const accessGroupId = trueFoundryAccessGroupId(provider);
  const set = provider.credentialSets[0] ?? null;
  const grants = provider.accessGrants.filter((grant) => grant.modelGroupId === accessGroupId && grant.credentialSetId === set?.id);
  const access: AccessValue = {
    allMembers: grants.some((grant) => grant.audience.type === "organization"),
    teamIds: grants.flatMap((grant) => grant.audience.type === "team" ? [grant.audience.teamId] : []),
    memberIds: grants.flatMap((grant) => grant.audience.type === "member" ? [grant.audience.memberId] : []),
  };
  const modelGroups = provider.modelGroups.filter((group) => group.id !== accessGroupId);

  async function run(kind: "sync" | "key" | "access" | "missing" | "costs" | "models" | "reset", label: string, action: () => Promise<string | null>) {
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

  const sync = () => run("sync", "sync-truefoundry-provider", async () => trueFoundrySyncSummary((await syncTrueFoundryProvider(provider.id, createAuditOperationContext())).sync));
  const saveKey = () => {
    if (!apiKey.trim()) return setError("Paste the new admin key.");
    if (apiKey.trim().startsWith("tfy_pat_")) return setError("This is a personal access token. Paste a virtual account token with the tenant admin role instead.");
    return run("key", "replace-truefoundry-key", async () => {
      const result = await updateTrueFoundryProvider(provider.id, { apiKey }, createAuditOperationContext());
      setApiKey("");
      setReplacing(false);
      return `Key replaced. ${trueFoundrySyncSummary(result.sync)}`;
    });
  };
  const setMissingUsers = (createMissingUsers: boolean) => run("missing", "update-truefoundry-missing-users", async () =>
    `${createMissingUsers ? "OpenWork now adds missing people to TrueFoundry." : "OpenWork no longer adds missing people to TrueFoundry."} ${trueFoundrySyncSummary((await updateTrueFoundryProvider(provider.id, { createMissingUsers }, createAuditOperationContext())).sync)}`);
  const setUsageCosts = (trackUsageCosts: boolean, acknowledged: boolean) => run("costs", "update-truefoundry-usage-costs", async () => {
    await updateTrueFoundryProvider(provider.id, { trackUsageCosts, ...(acknowledged ? { acknowledgeOpenWorkBypass: true } : {}) }, createAuditOperationContext());
    return trackUsageCosts ? "OpenWork now tracks known TrueFoundry request costs." : "OpenWork no longer tracks TrueFoundry usage costs.";
  });
  const saveBudgetAuthority = (budgetAuthority: BudgetAuthority) => {
    return run("costs", "update-truefoundry-budget-authority", async () => {
      await updateTrueFoundryBudgetAuthority(provider.id, budgetAuthority, createAuditOperationContext());
      return budgetAuthority === "provider" ? "Saved. OpenWork limits no longer apply to this connection." : "This connection now uses OpenWork limits when cost tracking is on.";
    });
  };
  const resetTokens = (entry: AttentionEntry) => run("reset", "reset-truefoundry-tokens", async () => {
    const result = await resetTrueFoundryMemberTokens(provider.id, entry.memberId, createAuditOperationContext());
    setResetting(null);
    const who = entry.name ?? entry.email ?? "This person";
    if (result.ready) return `Revoked ${who}'s TrueFoundry tokens and created a new key.`;
    return `Revoked ${who}'s TrueFoundry tokens, but OpenWork couldn't create a new key yet${result.message ? `: ${result.message}` : "."}`;
  }).finally(() => setResetting(null));
  const saveModels = (modelIds: string[] | null) => run("models", "update-truefoundry-models", async () => {
    const result = await updateTrueFoundryProvider(provider.id, { modelIds }, createAuditOperationContext());
    return `${modelIds === null ? "People now get every TrueFoundry model." : `People now get only the ${modelIds.length} ${modelIds.length === 1 ? "model" : "models"} you picked.`} ${trueFoundrySyncSummary(result.sync)}`;
  });
  const addGrant = (audience: Audience) => run("access", "add-truefoundry-access", async () => {
    if (!accessGroupId || !set) throw new Error("Sync TrueFoundry before granting access.");
    const context = createAuditOperationContext();
    await saveGatewayResource(provider.id, null, { resource: "access-grants", body: { audience, modelGroupId: accessGroupId, credentialSetId: set.id } }, context);
    if (audience.type === "organization") for (const grant of grants) if (grant.audience.type !== "organization") await deleteGatewayResource(provider.id, "access-grants", grant.id, context);
    return `Access saved. ${trueFoundrySyncSummary((await syncTrueFoundryProvider(provider.id, context)).sync)}`;
  });
  const removeGrant = (audience: Audience) => run("access", "remove-truefoundry-access", async () => {
    const grant = grants.find((entry) => JSON.stringify(entry.audience) === JSON.stringify(audience));
    const context = createAuditOperationContext();
    if (grant) await deleteGatewayResource(provider.id, "access-grants", grant.id, context);
    return `Access removed. ${trueFoundrySyncSummary((await syncTrueFoundryProvider(provider.id, context)).sync)}`;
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
        <span className="mx-1.5 text-gray-500">/</span><span className="text-gray-900">{provider.name}</span>
      </nav>
      <div className="mt-3 flex items-center gap-3">
        <Mark />
        <Heading className="min-w-0 flex-1 truncate text-[20px] font-medium tracking-[-0.02em] text-gray-900" data-testid="gateway-provider-title">{provider.name}</Heading>
        <DenButton icon={RefreshCw} loading={busy === "sync"} disabled={busy !== null && busy !== "sync"} onClick={() => void sync()} data-testid="truefoundry-sync">Sync</DenButton>
      </div>
      {error ? <DenNotice tone="error" message={error} className="mt-4" /> : null}
      {!error && status?.lastSyncError ? <DenNotice tone="error" message={`Last sync failed: ${status.lastSyncError} Fix the key or address, then sync again.`} className="mt-4" /> : null}

      <TrueFoundrySyncFeedback status={status} notice={notice} />

      {status ? (
        <section className={`${CARD} mt-5`} aria-labelledby="truefoundry-status-heading">
          <h2 id="truefoundry-status-heading" className="sr-only">Status</h2>
          <dl className="divide-y divide-gray-100" data-testid="truefoundry-status">
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">TrueFoundry</dt><dd className="min-w-0 flex-1 truncate font-mono text-[12px] text-gray-900">{status.controlPlaneUrl ?? "Not set"}</dd></div>
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Gateway</dt><dd className="min-w-0 flex-1 truncate font-mono text-[12px] text-gray-900">{status.gatewayBaseUrl ?? "Not set"}</dd></div>
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Keys</dt><dd className="flex-1 text-gray-900">OpenWork creates an API key for each person</dd></div>
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Models</dt><dd className="flex-1 text-gray-900">{status.modelCount}</dd></div>
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">People with keys</dt><dd className="flex-1 text-gray-900" data-testid="truefoundry-active-count">{status.activeMemberCount}</dd></div>
            {status.createdUserCount ? <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Added to TrueFoundry</dt><dd className="flex-1 text-gray-900">{status.createdUserCount}</dd></div> : null}
            <div className={ROW}><dt className="w-40 shrink-0 text-gray-500">Last sync</dt><dd className="flex-1 text-gray-900">{liteLlmSyncedLabel(status.lastSyncedAt)}</dd></div>
            <div className={ROW}>
              <dt className="w-40 shrink-0 text-gray-500">Admin key</dt>
              <dd className="flex min-w-0 flex-1 items-center gap-2">
                {replacing ? (
                  <>
                    <span className="min-w-0 flex-1"><DenSecretInput className="font-mono text-[12px]" value={apiKey} onChange={setApiKey} placeholder="tfy_va_…" autoComplete="new-password" aria-label="New admin key" data-testid="truefoundry-replace-key-input" /></span>
                    <DenButton size="sm" variant="ghost" disabled={busy === "key"} onClick={() => { setReplacing(false); setApiKey(""); }}>Keep saved key</DenButton>
                    <DenButton size="sm" loading={busy === "key"} onClick={() => void saveKey()} data-testid="truefoundry-save-key">Save key</DenButton>
                  </>
                ) : (
                  <>
                    <span className="flex flex-1 items-center gap-1.5 text-gray-900">{status.hasAdminKey ? <><Check className="h-4 w-4 text-emerald-600" aria-hidden="true" strokeWidth={1.5} />Saved</> : "Missing"}</span>
                    <DenButton size="sm" variant="secondary" disabled={busy !== null} onClick={() => setReplacing(true)} data-testid="truefoundry-replace-key">Replace key</DenButton>
                  </>
                )}
              </dd>
            </div>
          </dl>
          <MissingUsersSetting checked={status.createMissingUsers} disabled={busy !== null} onChange={(checked) => void setMissingUsers(checked)} />
          <TrueFoundryBudgetSettings status={status} disabled={busy !== null} onTrackCosts={(checked, acknowledged) => void setUsageCosts(checked, acknowledged)}
            checkBudgets={checkBudgets} onSetAuthority={(authority) => void saveBudgetAuthority(authority)} />
        </section>
      ) : <DenNotice tone="error" className="mt-5" message="This TrueFoundry provider has no sync state. Sync to repair it." />}

      {status && status.attentionCount > 0 ? (
        <section className={`${CARD} mt-3`} aria-labelledby="truefoundry-attention-heading">
          <h2 id="truefoundry-attention-heading" className={CARD_TITLE}>Needs attention</h2>
          <ul className="mt-1 divide-y divide-gray-100" data-testid="truefoundry-attention">
            {status.attention.map((entry) => (
              <li key={entry.memberId} className={ROW}>
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500"><User className="h-4 w-4" aria-hidden="true" strokeWidth={1.5} /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-gray-900">{entry.name ?? "Person"}</span>
                  <span className="block truncate text-[12px] text-gray-500" title={entry.message ?? undefined}>{entry.email ?? ""}</span>
                </span>
                <span className="text-[12px] text-amber-700" title={entry.message ?? undefined}>{trueFoundryAttentionLabel(entry.reason)}</span>
                {entry.reason === "token_limit"
                  ? <DenButton size="sm" variant="secondary" disabled={busy !== null} onClick={() => setResetting(entry)} data-testid={`truefoundry-reset-tokens-${entry.memberId}`}>Reset tokens</DenButton>
                  : null}
              </li>
            ))}
            {status.attention.length === 0
              ? <li className={`${ROW} text-[12px] text-gray-500`} data-testid="truefoundry-attention-hidden">{`${status.attentionCount} ${status.attentionCount === 1 ? "person" : "people"}. Names are hidden because you can't manage this provider.`}</li>
              : status.attentionCount > status.attention.length ? <li className={`${ROW} text-[12px] text-gray-500`}>{status.attentionCount - status.attention.length} more</li> : null}
          </ul>
        </section>
      ) : null}

      <ResetTokensDialog entry={reauthDialogOpen ? null : resetting} busy={busy === "reset"} onCancel={() => setResetting(null)} onConfirm={(entry) => void resetTokens(entry)} />

      <AccessList idPrefix="truefoundry" title={ACCESS_TITLE} value={access} busy={busy !== null}
        onEveryone={(checked) => void (checked ? addGrant({ type: "organization" }) : removeGrant({ type: "organization" }))}
        onAdd={(audience) => void addGrant(audience)} onRemove={(audience) => void removeGrant(audience)} />

      {status ? <TrueFoundryModelsCard key={JSON.stringify([status.selectedModelIds, status.availableModels.map((model) => model.id)])} status={status} busy={busy !== null} saving={busy === "models"} onSave={(modelIds) => void saveModels(modelIds)} /> : null}

      <section className={`${CARD} mt-3`} aria-labelledby="truefoundry-groups-heading">
        <h2 id="truefoundry-groups-heading" className={CARD_TITLE}>Model groups</h2>
        <ul className="mt-1 divide-y divide-gray-100" data-testid="truefoundry-groups">
          {modelGroups.map((group) => (
            <li key={group.id} className={ROW}>
              <span className="min-w-0 flex-1 truncate text-gray-900">{group.name}</span>
              <span className="text-[12px] text-gray-500">{group.modelIds.length} {group.modelIds.length === 1 ? "model" : "models"}</span>
            </li>
          ))}
          {!modelGroups.length ? <li className={`${ROW} text-gray-500`}>No groups yet. People get the group matching their TrueFoundry access when OpenWork creates their key.</li> : null}
        </ul>
      </section>

      <DenStickyActionBar sticky={false} summary={<span>{status ? `${trueFoundryStatusSummary(status)}, ${liteLlmSyncedLabel(status.lastSyncedAt).toLowerCase()}` : provider.name}</span>}>
        <AlertDialog.Root open={confirmDelete && !reauthDialogOpen} onOpenChange={(open) => { if (busy === "remove") return; setConfirmDelete(open); if (!open) removalLimits.reset(); }}>
          <AlertDialog.Trigger disabled={busy !== null} className={buttonVariants({ variant: "secondary" })} data-testid="gateway-provider-remove">Remove</AlertDialog.Trigger>
          <AlertDialog.Portal>
            <AlertDialog.Backdrop className="fixed inset-0 z-50 bg-gray-950/45" />
            <AlertDialog.Popup initialFocus={cancelDeleteRef} className="fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[16px] border border-gray-200 bg-white p-5 outline-none">
              <AlertDialog.Title className="text-[15px] font-medium text-gray-950">Remove {provider.name}?</AlertDialog.Title>
              <AlertDialog.Description className="mt-2 text-[13px] leading-5 text-gray-600">People lose these models, and the API keys OpenWork created in TrueFoundry are deleted. TrueFoundry users OpenWork added stay in TrueFoundry.</AlertDialog.Description>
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
