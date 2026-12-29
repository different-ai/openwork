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
import { GatewayMemberUsageSections, UsageSettingsSection, useGatewayMemberUsage } from "./gateway-member-usage-section";
import { gatewayApprovalKey, useGatewayApprovalDismissals } from "./gateway-usage-approval-store";
import { UsageLimitCard, UsageLimitLocked, UsageLimitRetry, useUsageLimitViewer } from "./usage-limit-card";
import { useOpenOrganizationPage } from "@/react-app/infra/organization-navigation";
import { openAlternativeModelPicker } from "@/app/lib/inference-access";
import { usePlatform } from "@/react-app/kernel/platform";
import { currentLocale, t } from "@/i18n";

export const GATEWAY_USAGE_SETTINGS_PATH = "/settings/usage";

export function GatewayResetTime({ value, midSentence = false }: { value: string; midSentence?: boolean }) {
  const text = formatGatewayReset(value, Date.now());
  return <time dateTime={value} title={new Date(value).toLocaleString(currentLocale())}>{midSentence ? `r${text.slice(1)}` : text}</time>;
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
      <label htmlFor={id} className="text-xs font-medium text-foreground">{t("cloud.what_do_you_need_it_for")}</label>
      <Textarea id={id} required maxLength={2000} value={reason} autoFocus onChange={(event) => setReason(event.target.value)} disabled={pending} className="min-h-16" />
      {error ? <p role="alert" className="text-xs text-muted-foreground">{t("cloud.your_request_couldnt_be_confirmed_check_your")}</p> : null}
      <div className="flex items-center justify-end gap-1">
        {onCancel ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>{t("common.cancel")}</Button> : null}
        <Button type="submit" size="sm" disabled={pending || !trimmed || trimmed.length > 2000}>{pending ? t("cloud.sending") : t("extensions.request_send")}</Button>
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
  const seeUsage = <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => navigate(GATEWAY_USAGE_SETTINGS_PATH)}>{t("common.see_usage")}</Button>;
  const staleNote = stale ? t("cloud.couldnt_refresh_showing_the_last_known_limit") : null;
  const forProvider = providerName ? ` ${t("cloud.for", { provider_name: providerName })}` : "";
  const switchNote = canSwitchProvider ? <span data-testid="gateway-usage-switch-provider"> {t("cloud.switch_to_a_model_from_another_provider")}</span> : null;

  if (state === "over_limit") {
    return (
      <ComposerNoticeCard testId="gateway-usage-notice" icon={<Gauge />}
        title={t("cloud.over", { used_micro_usd: formatGatewayMoney(bucket.usedMicroUsd - bucket.allowanceMicroUsd), gateway_period_possessives: gatewayPeriodPossessives[bucket.timeframe], allowance_micro_usd: formatGatewayMoney(bucket.allowanceMicroUsd), for_provider: forProvider })}
        detail={staleNote ?? <>{t("cloud.you_can_keep_working")} <GatewayResetTime value={bucket.resetAt} /></>}
        actions={seeUsage} />
    );
  }

  const retry = onRetry ? <UsageLimitRetry onRetry={onRetry} /> : null;
  const pendingBucket = buckets.find((item) => item.resetRequestStatus === "pending");
  if (pendingBucket) {
    return (
      <ComposerNoticeCard testId="gateway-usage-notice" icon={<Clock />}
        title={t("cloud.asked_for_more", { gateway_increase_micro_usd: formatGatewayMoney(gatewayIncreaseMicroUsd(pendingBucket)), gateway_period_labels: gatewayPeriodLabels[pendingBucket.timeframe].toLowerCase(), for_provider: forProvider })}
        detail={staleNote ?? <>{t("cloud.waiting_for_an_admin", { value: (switchNote ? "." : null) ?? "" })}{switchNote}</>}
        actions={<>{seeUsage}{retry}</>} />
    );
  }

  const askable = longestBlock(buckets.filter(canAsk));
  const amount = askable ? formatGatewayMoney(gatewayIncreaseMicroUsd(askable)) : null;
  if (asking && askable && amount) {
    return (
      <ComposerNoticeCard testId="gateway-usage-notice" icon={<LockKeyhole />}
        title={t("cloud.ask_for_more", { amount, gateway_period_labels: gatewayPeriodLabels[askable.timeframe].toLowerCase(), for_provider: forProvider })}
        detail={t("cloud.an_admin_reviews_it")}>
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
      title={t("cloud.youve_used", { gateway_period_possessives: gatewayPeriodPossessives[bucket.timeframe], allowance_micro_usd: formatGatewayMoney(bucket.allowanceMicroUsd), for_provider: forProvider })}
      reset={staleNote ?? <><GatewayResetTime value={bucket.resetAt} />{switchNote}</>}
      actions={<>
        {viewer.canBuy ? <Button size="sm" onClick={() => manage(viewer.denBaseUrl, "gatewayLimits")}>{t("cloud.raise_budget")}</Button>
          : askable && amount ? <Button size="sm" disabled={stale} onClick={() => { usage.reset.reset(); setAsking(true); }}>{t("cloud.ask_for_more_2", { amount })}</Button>
            : <UsageLimitLocked label={t("cloud.ask_an_admin_for_more")} reason={t("cloud.an_admin_can_raise_your_budget")} />}
        {sessionId ? <Button size="sm" variant="ghost" onClick={() => openAlternativeModelPicker(sessionId)}>{t("cloud.use_another_model")}</Button> : null}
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
        title={t("cloud.you_got_more", { extension_micro_usd: formatGatewayMoney(first.extensionMicroUsd), gateway_period_labels: gatewayPeriodLabels[first.timeframe].toLowerCase() })}
        detail={<>{t("cloud.for_2", { allowance_micro_usd: formatGatewayMoney(first.allowanceMicroUsd), gateway_period_labels: gatewayPeriodLabels[first.timeframe].toLowerCase() })} <GatewayResetTime value={first.resetAt} midSentence /></>}
        actions={<Button size="sm" variant="ghost" className="text-muted-foreground" aria-label={t("cloud.dismiss_usage_increase_approval")} onClick={() => dismiss(approved.map((bucket) => gatewayApprovalKey(JSON.stringify([scopeKey, bucket.extensionMicroUsd]), bucket)))}>{t("question_modal.dismiss")}</Button>} />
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
        <span className="flex-1">{t("common.usage")}</span>
        <ChevronRight className="size-3.5 text-muted-foreground" />
      </span>
      {usage.query.isPending ? <Skeleton className="ms-5.5 h-3 w-20" /> : null}
      {usage.query.isError ? <span className="ps-5.5 text-xs text-muted-foreground">{t("cloud.limits_not_verified")}</span> : null}
      {status && !usage.query.isError && !groups.length && !external.length ? <span className="ps-5.5 text-xs text-muted-foreground">{status.externalBudgets ? t("cloud.no_limit") : t("cloud.no_openwork_limit")}</span> : null}
      {external.map((budget) => <span key={budget.providerId} className="truncate ps-5.5 text-xs text-muted-foreground">{budget.providerName}: {gatewayExternalBudgetLabel(budget)}</span>)}
      {groups.map((group) => (
        <span key={group.key} className={`flex flex-col gap-0.5 ${labelled ? "pt-1" : ""}`} data-testid={group.providerName === null ? "gateway-usage-menu-default" : "gateway-usage-menu-provider"}>
          {labelled ? <span className="truncate ps-5.5 text-xs font-medium text-foreground">{group.providerName ?? (external.length ? t("cloud.default_openwork_limit") : t("settings.default_label"))}</span> : null}
          {group.buckets.map((bucket) => (
            <span key={bucket.id} className="flex justify-between ps-5.5 text-xs">
              <span className="text-muted-foreground">{gatewayPeriodLabels[bucket.timeframe]}</span>
              <span className="tabular-nums text-foreground">{t("cloud.left", { gateway_percent_left: gatewayPercentLeft(bucket) })}</span>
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
    <div aria-label={t("cloud.usage", { gateway_period_labels: gatewayPeriodLabels[bucket.timeframe] })} className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="text-foreground">{gatewayPeriodLabels[bucket.timeframe]}</span>
        <span className="tabular-nums text-foreground">{t("cloud.left_2", { left })}</span>
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{exhausted(bucket) ? <>{t("cloud.used_up")} <GatewayResetTime value={bucket.resetAt} /></> : <GatewayResetTime value={bucket.resetAt} />}</span>
        <span className="tabular-nums">{t("cloud.of_left", { max: formatGatewayMoney(Math.max(0, bucket.allowanceMicroUsd - bucket.usedMicroUsd)), allowance_micro_usd: formatGatewayMoney(bucket.allowanceMicroUsd) })}</span>
      </div>
      <Progress value={left} aria-label={t("cloud.of_left_2", { left, gateway_period_labels: gatewayPeriodLabels[bucket.timeframe].toLowerCase() })}
        className="gap-0 [&_[data-slot=progress-indicator]]:bg-foreground [&_[data-slot=progress-track]]:h-1" />
    </div>
  );
}

function RequestRow({ bucket, providerName, asking, onAsk, onCancel, onSubmit, pending, error, disabled }: {
  bucket: GatewayUsageBucket; providerName?: string; asking: boolean; pending: boolean; error: boolean; disabled: boolean;
  onAsk: () => void; onCancel: () => void; onSubmit: (reason: string) => void;
}) {
  const amount = formatGatewayMoney(gatewayIncreaseMicroUsd(bucket));
  const state = bucket.resetRequestStatus === "pending" ? <span className="flex items-center gap-1.5 text-foreground"><Clock className="size-3.5" />{t("cloud.asked_for_more_waiting_for_an_admin", { amount })}</span>
    : canAsk(bucket) ? null
      : bucket.resetRequestStatus === "approved" && bucket.extensionMicroUsd > 0 ? <span className="text-foreground">{t("cloud.added", { extension_micro_usd: formatGatewayMoney(bucket.extensionMicroUsd) })}</span>
        : bucket.resetRequestStatus === "denied" ? <span className="text-muted-foreground">{t("cloud.request_declined")}</span>
          : <span className="text-muted-foreground">{t("cloud.you_can_ask_once_it_runs_out")}</span>;
  return (
    <div aria-label={(providerName ? t("cloud.increase", { gateway_period_labels: gatewayPeriodLabels[bucket.timeframe], provider_name: providerName }) : t("cloud.increase_2", { gateway_period_labels: gatewayPeriodLabels[bucket.timeframe] }))} className="flex flex-col gap-3 px-3.5 py-2.5">
      <div className="flex min-h-7 items-center gap-3 text-[13px]">
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <span className="text-foreground">{gatewayPeriodLabels[bucket.timeframe]}</span>
          {providerName ? <span className="truncate text-xs text-muted-foreground">{providerName}</span> : null}
        </span>
        <span className="text-xs">{state ?? (asking ? null : <Button size="sm" disabled={disabled} onClick={onAsk}>{t("cloud.ask_for_more_2", { amount })}</Button>)}</span>
      </div>
      {asking && !state ? <GatewayIncreaseForm pending={pending} error={error} onCancel={onCancel} onSubmit={onSubmit} /> : null}
    </div>
  );
}

function TechnicalDetails({ status }: { status: GatewayUsageStatus }) {
  const { coverage } = status;
  const rows: [string, ReactNode][] = [];
  if (coverage.trackingStartedAt) rows.push([t("cloud.counting_since"), new Date(coverage.trackingStartedAt).toLocaleString(currentLocale())]);
  if (coverage.historicalCoverage === "unknown" || coverage.historicalUnknownReason != null) rows.push([t("cloud.spend_before_that"), t("cloud.not_counted")]);
  if (coverage.unpricedRequests > 0) rows.push([t("cloud.requests_without_a_price_yet"), String(coverage.unpricedRequests)]);
  if ((coverage.incompleteRequests ?? 0) > 0) rows.push([t("cloud.requests_still_being_counted"), String(coverage.incompleteRequests)]);
  if (typeof coverage.pendingRequests === "number" && coverage.pendingRequests > 0) rows.push([t("cloud.waiting_to_be_counted"), String(coverage.pendingRequests)]);
  rows.push([t("cloud.chats_still_running"), t("cloud.added_when_they_finish")]);
  if (coverage.lastSettlementAt) rows.push([t("cloud.last_updated"), new Date(coverage.lastSettlementAt).toLocaleString(currentLocale())]);
  return (
    <details className="group text-xs" data-testid="gateway-usage-technical-details">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />{t("mcp.technical_details")}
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
  const requestable = groups.flatMap((group) => group.buckets.map((bucket) => ({ bucket, providerName: labelled ? group.providerName ?? (external.length ? t("cloud.default_openwork_limit") : t("settings.default_label")) : undefined })))
    .filter(({ bucket }) => bucket.allowRequestReset);
  const content = !usage.authorized ? (
    <div className="flex flex-col items-start gap-3">
      <p className="text-[13px] text-muted-foreground">{t("cloud.sign_in_to_openwork_cloud_to_see")}</p>
      <Button size="sm" variant="outline" onClick={onOpenAccount}>{t("cloud.open_account")}</Button>
    </div>
  ) : usage.query.isPending ? (
    <div role="status" aria-label={t("cloud.loading_usage_limits")} className="flex flex-col gap-3">
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-28 w-full rounded-xl" />
    </div>
  ) : !status ? (
    <div className="flex flex-col items-start gap-3" role="alert">
      <p className="text-[13px] text-muted-foreground">{t("cloud.couldnt_load_your_usage_this_doesnt_mean")}</p>
      <Button size="sm" variant="outline" disabled={usage.query.isFetching} onClick={() => void usage.query.refetch()}>{t("common.try_again")}</Button>
    </div>
  ) : (
    <>
      {usage.query.isError ? (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          {t("cloud.couldnt_refresh_showing_the_last_known_limits")}
          <Button size="xs" variant="ghost" disabled={usage.query.isFetching} onClick={() => void usage.query.refetch()}>{t("common.try_again")}</Button>
        </p>
      ) : null}
      {external.length ? <UsageSettingsSection title={t("cloud.excluded_from_openwork_limits")} testId="gateway-provider-managed-budgets">
        {external.map((budget) => <div key={budget.providerId} className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2 text-[13px] last:border-b-0">
          {budget.portalUrl ? <Button size="xs" variant="link" className="px-0" onClick={() => budget.portalUrl && platform.openLink(budget.portalUrl)}>{budget.providerName}</Button> : <span>{budget.providerName}</span>}
          <span className="text-muted-foreground">{gatewayExternalBudgetLabel(budget)}</span>
        </div>)}
      </UsageSettingsSection> : null}
      {!groups.length && !external.length && !usage.query.isError ? (
        <UsageSettingsSection title={t("cloud.your_limits")}>
          <div className="px-3.5 py-3 text-[13px] text-foreground">{status.externalBudgets ? t("cloud.no_limit") : t("cloud.no_openwork_limit")}</div>
        </UsageSettingsSection>
      ) : groups.map((group) => (
        <UsageSettingsSection key={group.key}
          testId={group.providerName === null ? "gateway-usage-default-limit" : "gateway-usage-provider-limit"}
          title={!labelled ? t("cloud.your_limits") : group.providerName ?? (external.length ? t("cloud.default_openwork_limit") : t("settings.default_label"))}
          detail={external.length ? undefined : !labelled ? t("common.set_by_your_organization") : group.providerName === null ? t("cloud.for_providers_without_their_own_limit") : t("cloud.only_models_count_here", { provider_name: group.providerName })}>
          {group.buckets.map((bucket) => <LimitRow key={bucket.id} bucket={bucket} />)}
        </UsageSettingsSection>
      ))}
      {requestable.length ? (
        <UsageSettingsSection title={t("cloud.more_usage")} detail={t("cloud.each_approval_adds_25_of_your_base")}>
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
