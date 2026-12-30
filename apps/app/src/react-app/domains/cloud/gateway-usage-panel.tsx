import { useId, useState, type ReactNode } from "react";
import { CheckCircle2, ChevronRight, Clock, Gauge, LockKeyhole } from "lucide-react";
import { useNavigate } from "react-router";
import { gatewayExternalBudgetLabel, type GatewayUsageBucket, type GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  allGatewayUsageBuckets,
  formatGatewayMoney,
  formatGatewayReset,
  gatewayIncreaseMicroUsd,
  gatewayPercentLeft,
  gatewayPeriodLabels,
  gatewayUsageLimitGroups,
  gatewayPeriodPossessives,
} from "./gateway-usage-state";
import { useGatewayUsage } from "./use-gateway-usage";
import { GatewayMemberUsageSections, UsageSettingsSection } from "./gateway-member-usage-section";
import { gatewayApprovalKey, useGatewayApprovalDismissals } from "./gateway-usage-approval-store";
import { UsageLimitCard, UsageLimitLocked, UsageLimitRetry, useUsageLimitViewer } from "./usage-limit-card";
import { useOpenOrganizationPage } from "@/react-app/infra/organization-navigation";
import { openAlternativeModelPicker } from "@/app/lib/inference-access";
import { usePlatform } from "@/react-app/kernel/platform";
import { currentLocale } from "@/i18n";
import { useHostSubmit } from "@/react-app/kernel/modules/host-submit";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

export const GATEWAY_USAGE_SETTINGS_PATH = "/settings/usage";

export function GatewayResetTime({ value, midSentence = false }: { value: string; midSentence?: boolean }) {
  const text = formatGatewayReset(value, Date.now());
  return (
    <PublicPart path="settings.usage.resetTime" value={{}}>
      <time dateTime={value} title={new Date(value).toLocaleString(currentLocale())}>{midSentence ? `r${text.slice(1)}` : text}</time>
    </PublicPart>
  );
}

function exhausted(bucket: GatewayUsageBucket) {
  return bucket.usedMicroUsd >= bucket.allowanceMicroUsd;
}

function canAsk(bucket: GatewayUsageBucket) {
  return bucket.allowRequestReset && bucket.canRequestReset && bucket.resetRequestStatus !== "pending" && exhausted(bucket);
}

function longestBlock(buckets: GatewayUsageBucket[]) {
  return [...buckets].sort((a, b) => Date.parse(b.resetAt) - Date.parse(a.resetAt))[0];
}

export function ComposerNoticeCard({ icon, title, detail, actions, children, testId }: {
  icon: ReactNode; title: ReactNode; detail?: ReactNode; actions?: ReactNode; children?: ReactNode; testId?: string;
}) {
  return (
    <section data-testid={testId} className="mx-auto mb-2 flex w-full max-w-3xl flex-col gap-3 rounded-[14px] border border-border bg-background py-3 pe-3 ps-4">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="flex shrink-0 text-foreground [&_svg]:size-4">{icon}</span>
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="text-[13px] font-medium leading-5 text-foreground">{title}</h2>
          {detail ? <p className="text-xs leading-4 text-muted-foreground">{detail}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function GatewayIncreaseForm({ pending, error, onSubmit, onCancel }: {
  pending: boolean; error: boolean;
  onSubmit: (reason: string) => void;
  onCancel?: () => void;
}) {
  const [reason, setReason] = useState("");
  const submit = useHostSubmit();
  const id = useId();
  const trimmed = reason.trim();
  const disabled = pending || !trimmed || trimmed.length > 2000;
  return (
    <PublicPart path="settings.usage.request.form" value={{}}>
      <form className="flex flex-col gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (submit.accepts(event) && !disabled) onSubmit(trimmed);
      }}>
        <PublicPart path="settings.usage.request.reason" value={{ label: "What do you need it for?", disabled: pending }}>
          {({ label }) => <>
            <label htmlFor={id} className="text-xs font-medium text-foreground">{label}</label>
            <Textarea id={id} required maxLength={2000} value={reason} autoFocus onChange={(event) => setReason(event.target.value)} disabled={pending} className="min-h-16" />
          </>}
        </PublicPart>
        {error ? <p role="alert" className="text-xs text-muted-foreground">Your request couldn’t be confirmed. Check your usage before asking again.</p> : null}
        <div className="flex items-center justify-end gap-1">
          {onCancel ? (
            <PublicPart path="settings.usage.request.cancel" value={{ label: "Cancel", disabled: pending }}>
              {({ label }) => <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>{label}</Button>}
            </PublicPart>
          ) : null}
          <PublicPart path="settings.usage.request.send" value={{ disabled }}>
            <Button ref={submit.button} type="submit" size="sm" disabled={disabled}>{pending ? "Sending…" : "Send request"}</Button>
          </PublicPart>
        </div>
      </form>
    </PublicPart>
  );
}

export function GatewayUsageNotice({ state, status, stale, providerName = null, canSwitchProvider = false, sessionId, messageSaved = false, onRetry }: {
  state: "blocked" | "over_limit"; status: GatewayUsageStatus; stale: boolean;
  providerName?: string | null;
  canSwitchProvider?: boolean;
  sessionId?: string;
  messageSaved?: boolean;
  onRetry?: () => void;
}) {
  const navigate = useNavigate();
  const manage = useOpenOrganizationPage(usePlatform().openLink);
  const usage = useGatewayUsage(true);
  const [asking, setAsking] = useState(false);
  const viewer = useUsageLimitViewer();
  const buckets = status.buckets.filter((bucket) => exhausted(bucket) && (state !== "blocked" || bucket.hardLimit));
  const bucket = longestBlock(buckets);
  if (!bucket) return null;
  const seeUsage = (
    <PublicPart path="composer.usage.seeUsage" value={{ label: "See usage", invoke: () => navigate(GATEWAY_USAGE_SETTINGS_PATH) }}>
      {({ label, invoke }) => <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={invoke}>{label}</Button>}
    </PublicPart>
  );
  const staleNote = stale ? "Couldn’t refresh, showing the last known limit" : null;
  const forProvider = providerName ? ` for ${providerName}` : "";
  const switchNote = canSwitchProvider ? <span data-testid="gateway-usage-switch-provider"> Switch to a model from another provider to keep working.</span> : null;

  if (state === "over_limit") {
    return (
      <ComposerNoticeCard testId="gateway-usage-notice" icon={<Gauge />}
        title={`${formatGatewayMoney(bucket.usedMicroUsd - bucket.allowanceMicroUsd)} over ${gatewayPeriodPossessives[bucket.timeframe]} ${formatGatewayMoney(bucket.allowanceMicroUsd)}${forProvider}`}
        detail={staleNote ?? <>You can keep working. <GatewayResetTime value={bucket.resetAt} /></>}
        actions={seeUsage} />
    );
  }

  const retry = onRetry ? <UsageLimitRetry onRetry={onRetry} /> : null;
  const pendingBucket = buckets.find((item) => item.resetRequestStatus === "pending");
  if (pendingBucket) {
    return (
      <ComposerNoticeCard testId="gateway-usage-notice" icon={<Clock />}
        title={`Asked for ${formatGatewayMoney(gatewayIncreaseMicroUsd(pendingBucket))} more ${gatewayPeriodLabels[pendingBucket.timeframe].toLowerCase()}${forProvider}`}
        detail={staleNote ?? <>Waiting for an admin{switchNote ? "." : null}{switchNote}</>}
        actions={<>{seeUsage}{retry}</>} />
    );
  }

  const askable = longestBlock(buckets.filter(canAsk));
  const amount = askable ? formatGatewayMoney(gatewayIncreaseMicroUsd(askable)) : null;
  if (asking && askable && amount) {
    return (
      <ComposerNoticeCard testId="gateway-usage-notice" icon={<LockKeyhole />}
        title={`Ask for ${amount} more ${gatewayPeriodLabels[askable.timeframe].toLowerCase()}${forProvider}`}
        detail="An admin reviews it">
        <div className="ps-7">
          <PublicPart path="composer.usage.request" value={{}}>
            <GatewayIncreaseForm key={askable.id} pending={usage.reset.isPending} error={usage.reset.isError}
              onCancel={() => { usage.reset.reset(); setAsking(false); }}
              onSubmit={(reason) => usage.reset.mutate({ bucketId: askable.id, reason }, { onSuccess: () => setAsking(false) })} />
          </PublicPart>
          {retry ? <div className="mt-1 flex justify-end">{retry}</div> : null}
        </div>
      </ComposerNoticeCard>
    );
  }

  return (
    <UsageLimitCard testId="gateway-usage-notice" kind="gateway_budget" saved={messageSaved} onRetry={onRetry}
      title={`You’ve used ${gatewayPeriodPossessives[bucket.timeframe]} ${formatGatewayMoney(bucket.allowanceMicroUsd)}${forProvider}`}
      reset={staleNote ?? <><GatewayResetTime value={bucket.resetAt} />{switchNote}</>}
      actions={<>
        {viewer.canBuy ? (
          <PublicPart path="composer.usage.raiseBudget" value={{ label: "Raise budget" }}>
            {({ label }) => <Button size="sm" onClick={() => manage(viewer.denBaseUrl, "gatewayLimits")}>{label}</Button>}
          </PublicPart>
        ) : askable && amount ? (
          <PublicPart path="composer.usage.ask" value={{ disabled: stale }}>
            <Button size="sm" disabled={stale} onClick={() => { usage.reset.reset(); setAsking(true); }}>Ask for {amount} more</Button>
          </PublicPart>
        ) : <UsageLimitLocked label="Ask an admin for more" reason="An admin can raise your budget" />}
        {sessionId ? (
          <PublicPart path="composer.usage.switchModel" value={{ label: "Use another model" }}>
            {({ label }) => <Button size="sm" variant="ghost" onClick={() => openAlternativeModelPicker(sessionId)}>{label}</Button>}
          </PublicPart>
        ) : null}
        {seeUsage}
      </>} />
  );
}

function approvedUsageIncreases(status?: GatewayUsageStatus) {
  return (status ? allGatewayUsageBuckets(status) : []).filter((bucket) => bucket.resetRequestStatus === "approved"
    && bucket.extensionMicroUsd > 0 && Date.parse(bucket.resetAt) > Date.now());
}

export function GatewayUsageApprovalNotice() {
  const usage = useGatewayUsage(true);
  const dismissedKeys = useGatewayApprovalDismissals((state) => state.dismissedKeys);
  const dismiss = useGatewayApprovalDismissals((state) => state.dismiss);
  const scopeKey = usage.approvalScopeKey;
  const approved = scopeKey ? approvedUsageIncreases(usage.data).filter((bucket) =>
    !dismissedKeys.includes(gatewayApprovalKey(JSON.stringify([scopeKey, bucket.extensionMicroUsd]), bucket))) : [];
  if (!usage.active || usage.query.isError || !scopeKey || !approved.length) return null;
  const [first] = approved;
  return (
    <div role="status">
      <ComposerNoticeCard testId="gateway-usage-approved-notice" icon={<CheckCircle2 className="text-green-11" />}
        title={`You got ${formatGatewayMoney(first.extensionMicroUsd)} more ${gatewayPeriodLabels[first.timeframe].toLowerCase()}`}
        detail={<>{formatGatewayMoney(first.allowanceMicroUsd)} for {gatewayPeriodLabels[first.timeframe].toLowerCase()}, <GatewayResetTime value={first.resetAt} midSentence /></>}
        actions={
          <PublicPart path="composer.usage.approval.dismiss" value={{ label: "Dismiss" }}>
            {({ label }) => <Button size="sm" variant="ghost" className="text-muted-foreground" aria-label="Dismiss usage increase approval"
              onClick={() => dismiss(approved.map((bucket) => gatewayApprovalKey(JSON.stringify([scopeKey, bucket.extensionMicroUsd]), bucket)))}>{label}</Button>}
          </PublicPart>
        } />
    </div>
  );
}

export function GatewayUsageMenuItem() {
  const navigate = useNavigate();
  const usage = useGatewayUsage(true);
  if (!usage.authorized) return null;
  const status = usage.data;
  const groups = status ? gatewayUsageLimitGroups(status) : [];
  const external = status?.externalBudgets ?? [];
  const labelled = external.length > 0 || groups.some((group) => group.providerName !== null);
  return (
    <PublicPart path="sidebar.account.usage" value={{ label: "Usage", Icon: Gauge }}>
      {({ label, Icon }) => (
        <DropdownMenuItem data-testid="gateway-usage-menu-item" className="flex-col items-stretch gap-0.5" onClick={() => navigate(GATEWAY_USAGE_SETTINGS_PATH)}>
          <span className="flex items-center gap-2">
            <Icon className="size-3.5" />
            <span className="flex-1">{label}</span>
            <ChevronRight className="size-3.5 text-muted-foreground" />
          </span>
          {usage.query.isPending ? <Skeleton className="ms-5.5 h-3 w-20" /> : null}
          {usage.query.isError ? <span className="ps-5.5 text-xs text-muted-foreground">Limits not verified</span> : null}
          {status && !usage.query.isError && !groups.length && !external.length ? <span className="ps-5.5 text-xs text-muted-foreground">{status.externalBudgets ? "No limit" : "No OpenWork limit"}</span> : null}
          {external.map((budget) => (
            <PublicPart key={budget.providerId} path="sidebar.account.usage.external" value={{}}>
              <span className="truncate ps-5.5 text-xs text-muted-foreground">{budget.providerName}: {gatewayExternalBudgetLabel(budget)}</span>
            </PublicPart>
          ))}
          {groups.map((group) => (
            <span key={group.key} className={`flex flex-col gap-0.5 ${labelled ? "pt-1" : ""}`} data-testid={group.providerName === null ? "gateway-usage-menu-default" : "gateway-usage-menu-provider"}>
              {labelled ? <span className="truncate ps-5.5 text-xs font-medium text-foreground">{group.providerName ?? (external.length ? "Default OpenWork limit" : "Default")}</span> : null}
              {group.buckets.map((bucket) => (
                <PublicPart key={bucket.id} path="sidebar.account.usage.limit" value={{}}>
                  <span className="flex justify-between ps-5.5 text-xs">
                    <span className="text-muted-foreground">{gatewayPeriodLabels[bucket.timeframe]}</span>
                    <span className="tabular-nums text-foreground">{gatewayPercentLeft(bucket)}% left</span>
                  </span>
                </PublicPart>
              ))}
            </span>
          ))}
        </DropdownMenuItem>
      )}
    </PublicPart>
  );
}

function LimitRow({ bucket }: { bucket: GatewayUsageBucket }) {
  const left = gatewayPercentLeft(bucket);
  return (
    <div aria-label={`${gatewayPeriodLabels[bucket.timeframe]} usage`} className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="text-foreground">{gatewayPeriodLabels[bucket.timeframe]}</span>
        <span className="tabular-nums text-foreground">{left}% left</span>
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{exhausted(bucket) ? <>Used up. <GatewayResetTime value={bucket.resetAt} /></> : <GatewayResetTime value={bucket.resetAt} />}</span>
        <span className="tabular-nums">{formatGatewayMoney(Math.max(0, bucket.allowanceMicroUsd - bucket.usedMicroUsd))} of {formatGatewayMoney(bucket.allowanceMicroUsd)} left</span>
      </div>
      <PublicPart path="settings.usage.limits.progress" value={{}}>
        <Progress value={left} aria-label={`${left}% of ${gatewayPeriodLabels[bucket.timeframe].toLowerCase()} left`}
          className="gap-0 [&_[data-slot=progress-indicator]]:bg-foreground [&_[data-slot=progress-track]]:h-1" />
      </PublicPart>
    </div>
  );
}

function RequestRow({ bucket, providerName, asking, onAsk, onCancel, onSubmit, pending, error, disabled }: {
  bucket: GatewayUsageBucket; providerName?: string; asking: boolean; pending: boolean; error: boolean; disabled: boolean;
  onAsk: () => void; onCancel: () => void; onSubmit: (reason: string) => void;
}) {
  const amount = formatGatewayMoney(gatewayIncreaseMicroUsd(bucket));
  const state = bucket.resetRequestStatus === "pending" ? <span className="flex items-center gap-1.5 text-foreground"><Clock className="size-3.5" />Asked for {amount} more, waiting for an admin</span>
    : canAsk(bucket) ? null
      : bucket.resetRequestStatus === "approved" && bucket.extensionMicroUsd > 0 ? <span className="text-foreground">Added {formatGatewayMoney(bucket.extensionMicroUsd)}</span>
        : bucket.resetRequestStatus === "denied" ? <span className="text-muted-foreground">Request declined</span>
          : <span className="text-muted-foreground">You can ask once it runs out</span>;
  return (
    <PublicPart path="settings.usage.request.row" value={{}}>
      <div aria-label={`${gatewayPeriodLabels[bucket.timeframe]}${providerName ? ` ${providerName}` : ""} increase`} className="flex flex-col gap-3 px-3.5 py-2.5">
        <div className="flex min-h-7 items-center gap-3 text-[13px]">
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="text-foreground">{gatewayPeriodLabels[bucket.timeframe]}</span>
            {providerName ? <span className="truncate text-xs text-muted-foreground">{providerName}</span> : null}
          </span>
          <span className="text-xs">{state ?? (asking ? null : (
            <PublicPart path="settings.usage.request.ask" value={{ disabled }}>
              <Button size="sm" disabled={disabled} onClick={onAsk}>Ask for {amount} more</Button>
            </PublicPart>
          ))}</span>
        </div>
        {asking && !state ? <GatewayIncreaseForm pending={pending} error={error} onCancel={onCancel} onSubmit={onSubmit} /> : null}
      </div>
    </PublicPart>
  );
}

function TechnicalDetails({ status }: { status: GatewayUsageStatus }) {
  const { coverage } = status;
  const rows: [string, ReactNode][] = [];
  if (coverage.trackingStartedAt) rows.push(["Counting since", new Date(coverage.trackingStartedAt).toLocaleString(currentLocale())]);
  if (coverage.historicalCoverage === "unknown" || coverage.historicalUnknownReason != null) rows.push(["Spend before that", "Not counted"]);
  if (coverage.unpricedRequests > 0) rows.push(["Requests without a price yet", String(coverage.unpricedRequests)]);
  if ((coverage.incompleteRequests ?? 0) > 0) rows.push(["Requests still being counted", String(coverage.incompleteRequests)]);
  if (typeof coverage.pendingRequests === "number" && coverage.pendingRequests > 0) rows.push(["Waiting to be counted", String(coverage.pendingRequests)]);
  rows.push(["Chats still running", "Added when they finish"]);
  if (coverage.lastSettlementAt) rows.push(["Last updated", new Date(coverage.lastSettlementAt).toLocaleString(currentLocale())]);
  return (
    <PublicPart path="settings.usage.details" value={{ label: "Technical details", Icon: ChevronRight }}>
      {({ label, Icon }) => (
        <details className="group text-xs" data-testid="gateway-usage-technical-details">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
            <Icon className="size-3.5 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />{label}
          </summary>
          <dl className="flex max-w-sm flex-col gap-2 ps-5 pt-3">
            {rows.map(([term, value]) => (
              <div key={term} className="flex justify-between gap-4">
                <dt className="text-muted-foreground">{term}</dt>
                <dd className="text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </PublicPart>
  );
}

function UsageRequests({ rows, reset, stale }: {
  rows: { bucket: GatewayUsageBucket; providerName?: string }[];
  reset: ReturnType<typeof useGatewayUsage>["reset"];
  stale: boolean;
}) {
  const [askingId, setAskingId] = useState<string | null>(null);
  return (
    <PublicPart path="settings.usage.request" value={{ label: "More usage" }}>
      {({ label }) => (
        <UsageSettingsSection title={label} detail="Each approval adds 25% of your base allowance">
          {rows.map(({ bucket, providerName }) => (
            <RequestRow key={bucket.id} bucket={bucket} providerName={providerName} asking={askingId === bucket.id}
              pending={reset.isPending} error={reset.isError} disabled={stale || reset.isPending}
              onAsk={() => { reset.reset(); setAskingId(bucket.id); }}
              onCancel={() => { reset.reset(); setAskingId(null); }}
              onSubmit={(reason) => reset.mutate({ bucketId: bucket.id, reason }, { onSuccess: () => setAskingId(null) })} />
          ))}
        </UsageSettingsSection>
      )}
    </PublicPart>
  );
}

export function GatewayUsageSettingsView({ onOpenAccount }: { onOpenAccount: () => void }) {
  const usage = useGatewayUsage(true, true);
  const platform = usePlatform();
  const status = usage.data;
  const external = status?.externalBudgets ?? [];
  const groups = status ? gatewayUsageLimitGroups(status) : [];
  const labelled = external.length > 0 || groups.some((group) => group.providerName !== null);
  const requestable = groups.flatMap((group) => group.buckets.map((bucket) => ({ bucket, providerName: labelled ? group.providerName ?? (external.length ? "Default OpenWork limit" : "Default") : undefined })))
    .filter(({ bucket }) => bucket.allowRequestReset);
  const retry = (
    <PublicPart path="settings.usage.retry" value={{ label: "Try again", disabled: usage.query.isFetching }}>
      {({ label }) => <Button size={status ? "xs" : "sm"} variant={status ? "ghost" : "outline"} disabled={usage.query.isFetching}
        onClick={() => void usage.query.refetch()}>{label}</Button>}
    </PublicPart>
  );
  const content = !usage.authorized ? (
    <div className="flex flex-col items-start gap-3">
      <p className="text-[13px] text-muted-foreground">Sign in to OpenWork Cloud to see your usage limits.</p>
      <PublicPart path="settings.usage.account" value={{ label: "Open Account" }}>
        {({ label }) => <Button size="sm" variant="outline" onClick={onOpenAccount}>{label}</Button>}
      </PublicPart>
    </div>
  ) : usage.query.isPending ? (
    <PublicPart path="settings.usage.loading" value={{}}>
      <div role="status" aria-label="Loading usage limits" className="flex flex-col gap-3">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-28 w-full rounded-xl" />
      </div>
    </PublicPart>
  ) : !status ? (
    <div className="flex flex-col items-start gap-3" role="alert">
      <p className="text-[13px] text-muted-foreground">Couldn’t load your usage. This doesn’t mean you have no limit.</p>
      {retry}
    </div>
  ) : (
    <>
      {usage.query.isError ? (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          Couldn’t refresh, showing the last known limits.
          {retry}
        </p>
      ) : null}
      {external.length ? (
        <PublicPart path="settings.usage.external" value={{ label: "Excluded from OpenWork limits" }}>
          {({ label }) => (
            <UsageSettingsSection title={label} testId="gateway-provider-managed-budgets">
              {external.map((budget) => (
                <PublicPart key={budget.providerId} path="settings.usage.external.provider" value={{}}>
                  <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2 text-[13px] last:border-b-0">
                    {budget.portalUrl ? <Button size="xs" variant="link" className="px-0" onClick={() => budget.portalUrl && platform.openLink(budget.portalUrl)}>{budget.providerName}</Button> : <span>{budget.providerName}</span>}
                    <span className="text-muted-foreground">{gatewayExternalBudgetLabel(budget)}</span>
                  </div>
                </PublicPart>
              ))}
            </UsageSettingsSection>
          )}
        </PublicPart>
      ) : null}
      {!groups.length && !external.length && !usage.query.isError ? (
        <PublicPart path="settings.usage.limits" value={{ label: "Your limits" }}>
          {({ label }) => <UsageSettingsSection title={label}>
            <div className="px-3.5 py-3 text-[13px] text-foreground">{status.externalBudgets ? "No limit" : "No OpenWork limit"}</div>
          </UsageSettingsSection>}
        </PublicPart>
      ) : groups.map((group) => {
        const rows = group.buckets.map((bucket) => (
          <PublicPart key={bucket.id} path="settings.usage.limits.row" value={{}}>
            <LimitRow bucket={bucket} />
          </PublicPart>
        ));
        return labelled ? (
          <PublicPart key={group.key} path="settings.usage.limits.provider" value={{}}>
            <UsageSettingsSection testId={group.providerName === null ? "gateway-usage-default-limit" : "gateway-usage-provider-limit"}
              title={group.providerName ?? (external.length ? "Default OpenWork limit" : "Default")}
              detail={external.length ? undefined : group.providerName === null ? "For providers without their own limit" : `Only ${group.providerName} models count here`}>
              {rows}
            </UsageSettingsSection>
          </PublicPart>
        ) : (
          <PublicPart key={group.key} path="settings.usage.limits" value={{ label: "Your limits" }}>
            {({ label }) => <UsageSettingsSection testId="gateway-usage-default-limit" title={label} detail="Set by your organization">{rows}</UsageSettingsSection>}
          </PublicPart>
        );
      })}
      {requestable.length ? <UsageRequests rows={requestable} reset={usage.reset} stale={usage.query.isError} /> : null}
      <TechnicalDetails status={status} />
    </>
  );
  return (
    <div key={usage.scopeKey} data-testid="gateway-usage-settings" className="flex w-full max-w-3xl flex-col gap-8">
      {content}
      {usage.authorized ? <GatewayMemberUsageSections /> : null}
    </div>
  );
}
