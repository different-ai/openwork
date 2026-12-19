import { useId, useState, type ReactNode } from "react";
import { CheckCircle2, ChevronRight, Clock, Gauge, LockKeyhole } from "lucide-react";
import { useNavigate } from "react-router";
import type { GatewayExternalBudget, GatewayUsageBucket, GatewayUsageStatus } from "@openwork/types/den/gateway-usage-limits";
import { t } from "@/i18n";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  allGatewayUsageBuckets,
  formatGatewayMoney,
  gatewayIncreaseMicroUsd,
  gatewayPercentLeft,
  gatewayUsageLimitGroups,
} from "./gateway-usage-state";
import { useGatewayUsage } from "./use-gateway-usage";
import { GatewayMemberUsageSections, UsageSettingsSection, useGatewayMemberUsage } from "./gateway-member-usage-section";
import { gatewayApprovalKey, useGatewayApprovalDismissals } from "./gateway-usage-approval-store";
import { UsageLimitCard, UsageLimitLocked, UsageLimitRetry, useUsageLimitViewer } from "./usage-limit-card";
import { useOpenOrganizationPage } from "@/react-app/infra/organization-navigation";
import { openAlternativeModelPicker } from "@/app/lib/inference-access";
import { usePlatform } from "@/react-app/kernel/platform";

export const GATEWAY_USAGE_SETTINGS_PATH = "/settings/usage";

const PERIOD_LABEL_KEYS: Record<GatewayUsageBucket["timeframe"], string> = {
  day: "settings.usage.period_day", week: "settings.usage.period_week", month: "settings.usage.period_month",
};
function periodLabel(timeframe: GatewayUsageBucket["timeframe"], lower = false) {
  const label = t(PERIOD_LABEL_KEYS[timeframe]);
  return lower ? label.toLowerCase() : label;
}
function defaultLimitLabel(external: boolean) {
  return t(external ? "settings.usage.default_openwork_limit" : "settings.usage.default_limit");
}
function externalBudgetLabel(budget: GatewayExternalBudget) {
  if (budget.mode === "untracked") return t(budget.partial ? "settings.usage.some_requests_unlimited" : "settings.usage.not_limited");
  return t(budget.providerKind === "truefoundry" ? "settings.usage.truefoundry_budgets" : "settings.usage.provider_budgets");
}

export function GatewayResetTime({ value, midSentence = false }: { value: string; midSentence?: boolean }) {
  const ms = Date.parse(value) - Date.now();
  let text: string;
  if (ms < 60 * 60_000) {
    text = t("settings.usage.resets_in_minutes", { count: Math.max(1, Math.round(ms / 60_000)) });
  } else if (ms < 24 * 60 * 60_000) {
    text = t("settings.usage.resets_in_hours", { count: Math.round(ms / (60 * 60_000)) });
  } else {
    text = t("settings.usage.resets_on", { date: new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(value)) });
  }
  return <time dateTime={value} title={new Date(value).toLocaleString()}>{midSentence ? text.charAt(0).toLowerCase() + text.slice(1) : text}</time>;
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
  const id = useId();
  const trimmed = reason.trim();
  return (
    <form className="flex flex-col gap-2" onSubmit={(event) => {
      event.preventDefault();
      if (!pending && trimmed && trimmed.length <= 2000) onSubmit(trimmed);
    }}>
      <label htmlFor={id} className="text-xs font-medium text-foreground">{t("settings.usage.need_reason")}</label>
      <Textarea id={id} required maxLength={2000} value={reason} autoFocus onChange={(event) => setReason(event.target.value)} disabled={pending} className="min-h-16" />
      {error ? <p role="alert" className="text-xs text-muted-foreground">{t("settings.usage.request_unconfirmed")}</p> : null}
      <div className="flex items-center justify-end gap-1">
        {onCancel ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>{t("common.cancel")}</Button> : null}
        <Button type="submit" size="sm" disabled={pending || !trimmed || trimmed.length > 2000}>{t(pending ? "settings.usage.sending" : "settings.usage.send_request")}</Button>
      </div>
    </form>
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
  const seeUsage = <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => navigate(GATEWAY_USAGE_SETTINGS_PATH)}>{t("settings.usage.see_usage")}</Button>;
  const staleNote = stale ? t("settings.usage.stale_limit") : null;
  const forProvider = providerName ? t("settings.usage.for_provider", { name: providerName }) : "";
  const switchNote = canSwitchProvider ? <span data-testid="gateway-usage-switch-provider">{t("settings.usage.switch_provider")}</span> : null;

  if (state === "over_limit") {
    return (
      <ComposerNoticeCard testId="gateway-usage-notice" icon={<Gauge />}
        title={t("settings.usage.over_allowance", { amount: formatGatewayMoney(bucket.usedMicroUsd - bucket.allowanceMicroUsd), period: periodLabel(bucket.timeframe, true), allowance: formatGatewayMoney(bucket.allowanceMicroUsd), provider: forProvider })}
        detail={staleNote ?? <>{t("settings.usage.can_keep_working")} <GatewayResetTime value={bucket.resetAt} /></>}
        actions={seeUsage} />
    );
  }

  const retry = onRetry ? <UsageLimitRetry onRetry={onRetry} /> : null;
  const pendingBucket = buckets.find((item) => item.resetRequestStatus === "pending");
  if (pendingBucket) {
    return (
      <ComposerNoticeCard testId="gateway-usage-notice" icon={<Clock />}
        title={t("settings.usage.asked_more", { amount: formatGatewayMoney(gatewayIncreaseMicroUsd(pendingBucket)), period: periodLabel(pendingBucket.timeframe, true), provider: forProvider })}
        detail={staleNote ?? <>{t("settings.usage.waiting_admin")}{switchNote ? "." : null}{switchNote}</>}
        actions={<>{seeUsage}{retry}</>} />
    );
  }

  const askable = longestBlock(buckets.filter(canAsk));
  const amount = askable ? formatGatewayMoney(gatewayIncreaseMicroUsd(askable)) : null;
  if (asking && askable && amount) {
    return (
      <ComposerNoticeCard testId="gateway-usage-notice" icon={<LockKeyhole />}
        title={t("settings.usage.ask_more", { amount, period: periodLabel(askable.timeframe, true), provider: forProvider })}
        detail={t("settings.usage.admin_reviews")}>
        <div className="ps-7">
          <GatewayIncreaseForm pending={usage.reset.isPending} error={usage.reset.isError}
            onCancel={() => { usage.reset.reset(); setAsking(false); }}
            onSubmit={(reason) => usage.reset.mutate({ bucketId: askable.id, reason }, { onSuccess: () => setAsking(false) })} />
          {retry ? <div className="mt-1 flex justify-end">{retry}</div> : null}
        </div>
      </ComposerNoticeCard>
    );
  }

  return (
    <UsageLimitCard testId="gateway-usage-notice" kind="gateway_budget" saved={messageSaved} onRetry={onRetry}
      title={t("settings.usage.used_allowance", { period: periodLabel(bucket.timeframe, true), allowance: formatGatewayMoney(bucket.allowanceMicroUsd), provider: forProvider })}
      reset={staleNote ?? <><GatewayResetTime value={bucket.resetAt} />{switchNote}</>}
      actions={<>
        {viewer.canBuy ? <Button size="sm" onClick={() => manage(viewer.denBaseUrl, "gatewayLimits")}>{t("settings.usage.raise_budget")}</Button>
          : askable && amount ? <Button size="sm" disabled={stale} onClick={() => { usage.reset.reset(); setAsking(true); }}>{t("settings.usage.ask_amount_more", { amount })}</Button>
            : <UsageLimitLocked label={t("settings.usage.ask_admin_more")} reason={t("settings.usage.admin_can_raise")} />}
        {sessionId ? <Button size="sm" variant="ghost" onClick={() => openAlternativeModelPicker(sessionId)}>{t("settings.usage.use_another_model")}</Button> : null}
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
        title={t("settings.usage.got_more", { amount: formatGatewayMoney(first.extensionMicroUsd), period: periodLabel(first.timeframe, true) })}
        detail={<>{t("settings.usage.allowance_for_period", { allowance: formatGatewayMoney(first.allowanceMicroUsd), period: periodLabel(first.timeframe, true) })}, <GatewayResetTime value={first.resetAt} midSentence /></>}
        actions={<Button size="sm" variant="ghost" className="text-muted-foreground" aria-label={t("settings.usage.dismiss_approval")} onClick={() => dismiss(approved.map((bucket) => gatewayApprovalKey(JSON.stringify([scopeKey, bucket.extensionMicroUsd]), bucket)))}>{t("settings.usage.dismiss")}</Button>} />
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
    <DropdownMenuItem data-testid="gateway-usage-menu-item" className="flex-col items-stretch gap-0.5" onClick={() => navigate(GATEWAY_USAGE_SETTINGS_PATH)}>
      <span className="flex items-center gap-2">
        <Gauge className="size-3.5" />
        <span className="flex-1">{t("settings.tab_usage")}</span>
        <ChevronRight className="size-3.5 text-muted-foreground" />
      </span>
      {usage.query.isPending ? <Skeleton className="ms-5.5 h-3 w-20" /> : null}
      {usage.query.isError ? <span className="ps-5.5 text-xs text-muted-foreground">{t("settings.usage.limits_unverified")}</span> : null}
      {status && !usage.query.isError && !groups.length && !external.length ? <span className="ps-5.5 text-xs text-muted-foreground">{t(status.externalBudgets ? "settings.usage.no_limit" : "settings.usage.no_openwork_limit")}</span> : null}
      {external.map((budget) => <span key={budget.providerId} className="truncate ps-5.5 text-xs text-muted-foreground">{budget.providerName}: {externalBudgetLabel(budget)}</span>)}
      {groups.map((group) => (
        <span key={group.key} className={`flex flex-col gap-0.5 ${labelled ? "pt-1" : ""}`} data-testid={group.providerName === null ? "gateway-usage-menu-default" : "gateway-usage-menu-provider"}>
          {labelled ? <span className="truncate ps-5.5 text-xs font-medium text-foreground">{group.providerName ?? defaultLimitLabel(external.length > 0)}</span> : null}
          {group.buckets.map((bucket) => (
            <span key={bucket.id} className="flex justify-between ps-5.5 text-xs">
              <span className="text-muted-foreground">{periodLabel(bucket.timeframe)}</span>
              <span className="tabular-nums text-foreground">{t("settings.usage.percent_left", { count: gatewayPercentLeft(bucket) })}</span>
            </span>
          ))}
        </span>
      ))}
    </DropdownMenuItem>
  );
}

function LimitRow({ bucket }: { bucket: GatewayUsageBucket }) {
  const left = gatewayPercentLeft(bucket);
  return (
    <div aria-label={t("settings.usage.period_usage", { period: periodLabel(bucket.timeframe) })} className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="text-foreground">{periodLabel(bucket.timeframe)}</span>
        <span className="tabular-nums text-foreground">{t("settings.usage.percent_left", { count: left })}</span>
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{exhausted(bucket) ? <>{t("settings.usage.used_up")} <GatewayResetTime value={bucket.resetAt} /></> : <GatewayResetTime value={bucket.resetAt} />}</span>
        <span className="tabular-nums">{t("settings.usage.amount_of_left", { amount: formatGatewayMoney(Math.max(0, bucket.allowanceMicroUsd - bucket.usedMicroUsd)), total: formatGatewayMoney(bucket.allowanceMicroUsd) })}</span>
      </div>
      <Progress value={left} aria-label={t("settings.usage.percent_period_left", { count: left, period: periodLabel(bucket.timeframe, true) })}
        className="gap-0 [&_[data-slot=progress-indicator]]:bg-foreground [&_[data-slot=progress-track]]:h-1" />
    </div>
  );
}

function RequestRow({ bucket, providerName, asking, onAsk, onCancel, onSubmit, pending, error, disabled }: {
  bucket: GatewayUsageBucket; providerName?: string; asking: boolean; pending: boolean; error: boolean; disabled: boolean;
  onAsk: () => void; onCancel: () => void; onSubmit: (reason: string) => void;
}) {
  const amount = formatGatewayMoney(gatewayIncreaseMicroUsd(bucket));
  const providerSuffix = providerName ? t("settings.usage.for_provider", { name: providerName }) : "";
  const state = bucket.resetRequestStatus === "pending" ? <span className="flex items-center gap-1.5 text-foreground"><Clock className="size-3.5" />{t("settings.usage.asked_waiting", { amount })}</span>
    : canAsk(bucket) ? null
      : bucket.resetRequestStatus === "approved" && bucket.extensionMicroUsd > 0 ? <span className="text-foreground">{t("settings.usage.added_amount", { amount: formatGatewayMoney(bucket.extensionMicroUsd) })}</span>
        : bucket.resetRequestStatus === "denied" ? <span className="text-muted-foreground">{t("settings.usage.request_declined")}</span>
          : <span className="text-muted-foreground">{t("settings.usage.ask_when_runs_out")}</span>;
  return (
    <div aria-label={t("settings.usage.increase_label", { period: periodLabel(bucket.timeframe, true), provider: providerSuffix })} className="flex flex-col gap-3 px-3.5 py-2.5">
      <div className="flex min-h-7 items-center gap-3 text-[13px]">
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="text-foreground">{periodLabel(bucket.timeframe)}</span>
          {providerName ? <span className="truncate text-xs text-muted-foreground">{providerName}</span> : null}
        </span>
        <span className="text-xs">{state ?? (asking ? null : <Button size="sm" disabled={disabled} onClick={onAsk}>{t("settings.usage.ask_amount_more", { amount })}</Button>)}</span>
      </div>
      {asking && !state ? <GatewayIncreaseForm pending={pending} error={error} onCancel={onCancel} onSubmit={onSubmit} /> : null}
    </div>
  );
}

function TechnicalDetails({ status }: { status: GatewayUsageStatus }) {
  const { coverage } = status;
  const rows: [string, ReactNode][] = [];
  if (coverage.trackingStartedAt) rows.push([t("settings.usage.counting_since"), new Date(coverage.trackingStartedAt).toLocaleString()]);
  if (coverage.historicalCoverage === "unknown" || coverage.historicalUnknownReason != null) rows.push([t("settings.usage.spend_before"), t("settings.usage.not_counted")]);
  if (coverage.unpricedRequests > 0) rows.push([t("settings.usage.requests_without_price"), String(coverage.unpricedRequests)]);
  if ((coverage.incompleteRequests ?? 0) > 0) rows.push([t("settings.usage.requests_counting"), String(coverage.incompleteRequests)]);
  if (typeof coverage.pendingRequests === "number" && coverage.pendingRequests > 0) rows.push([t("settings.usage.waiting_counted"), String(coverage.pendingRequests)]);
  rows.push([t("settings.usage.chats_running"), t("settings.usage.added_when_finish")]);
  if (coverage.lastSettlementAt) rows.push([t("settings.usage.last_updated"), new Date(coverage.lastSettlementAt).toLocaleString()]);
  return (
    <details className="group text-xs" data-testid="gateway-usage-technical-details">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />{t("settings.usage.technical_details")}
      </summary>
      <dl className="flex max-w-sm flex-col gap-2 ps-5 pt-3">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export function GatewayUsageSettingsView({ onOpenAccount }: { onOpenAccount: () => void }) {
  const usage = useGatewayUsage(true, true);
  const platform = usePlatform();
  const memberUsage = useGatewayMemberUsage();
  const [askingId, setAskingId] = useState<string | null>(null);
  const status = usage.data;
  const external = status?.externalBudgets ?? [];
  const groups = status ? gatewayUsageLimitGroups(status) : [];
  const labelled = external.length > 0 || groups.some((group) => group.providerName !== null);
  const requestable = groups.flatMap((group) => group.buckets.map((bucket) => ({ bucket, providerName: labelled ? group.providerName ?? defaultLimitLabel(external.length > 0) : undefined })))
    .filter(({ bucket }) => bucket.allowRequestReset);
  const content = !usage.authorized ? (
    <div className="flex flex-col items-start gap-3">
      <p className="text-[13px] text-muted-foreground">{t("settings.usage.signin_limits")}</p>
      <Button size="sm" variant="outline" onClick={onOpenAccount}>{t("settings.usage.open_account")}</Button>
    </div>
  ) : usage.query.isPending ? (
    <div role="status" aria-label={t("settings.usage.loading_limits")} className="flex flex-col gap-3">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-28 w-full rounded-xl" />
    </div>
  ) : !status ? (
    <div className="flex flex-col items-start gap-3" role="alert">
      <p className="text-[13px] text-muted-foreground">{t("settings.usage.load_failed")}</p>
      <Button size="sm" variant="outline" disabled={usage.query.isFetching} onClick={() => void usage.query.refetch()}>{t("settings.usage.try_again")}</Button>
    </div>
  ) : (
    <>
      {usage.query.isError ? (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          {t("settings.usage.refresh_stale_limits")}
          <Button size="xs" variant="ghost" disabled={usage.query.isFetching} onClick={() => void usage.query.refetch()}>{t("settings.usage.try_again")}</Button>
        </p>
      ) : null}
      {external.length ? <UsageSettingsSection title={t("settings.usage.excluded_limits")} testId="gateway-provider-managed-budgets">
        {external.map((budget) => <div key={budget.providerId} className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2 text-[13px] last:border-b-0">
          {budget.portalUrl ? <Button size="xs" variant="link" className="px-0" onClick={() => budget.portalUrl && platform.openLink(budget.portalUrl)}>{budget.providerName}</Button> : <span>{budget.providerName}</span>}
          <span className="text-muted-foreground">{externalBudgetLabel(budget)}</span>
        </div>)}
      </UsageSettingsSection> : null}
      {!groups.length && !external.length && !usage.query.isError ? (
        <UsageSettingsSection title={t("settings.usage.your_limits")}>
          <div className="px-3.5 py-3 text-[13px] text-foreground">{t(status.externalBudgets ? "settings.usage.no_limit" : "settings.usage.no_openwork_limit")}</div>
        </UsageSettingsSection>
      ) : groups.map((group) => (
        <UsageSettingsSection key={group.key}
          testId={group.providerName === null ? "gateway-usage-default-limit" : "gateway-usage-provider-limit"}
          title={!labelled ? t("settings.usage.your_limits") : group.providerName ?? defaultLimitLabel(external.length > 0)}
          detail={external.length ? undefined : !labelled ? t("settings.usage.set_by_org") : group.providerName === null ? t("settings.usage.without_own_limit") : t("settings.usage.only_provider_models", { name: group.providerName })}>
          {group.buckets.map((bucket) => <LimitRow key={bucket.id} bucket={bucket} />)}
        </UsageSettingsSection>
      ))}
      {requestable.length ? (
        <UsageSettingsSection title={t("settings.usage.more_usage")} detail={t("settings.usage.approval_adds")}>
          {requestable.map(({ bucket, providerName }) => (
            <RequestRow key={bucket.id} bucket={bucket} providerName={providerName} asking={askingId === bucket.id}
              pending={usage.reset.isPending} error={usage.reset.isError} disabled={usage.query.isError || usage.reset.isPending}
              onAsk={() => { usage.reset.reset(); setAskingId(bucket.id); }}
              onCancel={() => { usage.reset.reset(); setAskingId(null); }}
              onSubmit={(reason) => usage.reset.mutate({ bucketId: bucket.id, reason }, { onSuccess: () => setAskingId(null) })} />
          ))}
        </UsageSettingsSection>
      ) : null}
      <TechnicalDetails status={status} />
    </>
  );
  return (
    <div data-testid="gateway-usage-settings" className="flex w-full max-w-3xl flex-col gap-8">
      {content}
      {usage.authorized ? <GatewayMemberUsageSections memberUsage={memberUsage} /> : null}
    </div>
  );
}
