import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import {
  formatGatewaySpend,
  gatewayMemberSeriesTotals,
  gatewayMemberUsageMetrics,
  gatewayModelCostComparison,
  type GatewayListedPrice,
} from "@openwork/types/den/gateway-member-usage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { createDenClient, DenApiError } from "@/app/lib/den";
import { denDashboardUrl } from "@/app/lib/den-dashboard-links";
import { readGatewayUsageScope as readScope, subscribeGatewayUsageScope } from "@/app/lib/gateway-usage-scope";
import { usePlatform } from "@/react-app/kernel/platform";
import { useDenAuth } from "./den-auth-provider";
import { gatewayUsageQueryPrefix } from "./gateway-usage-state";
import { currentLocale, t } from "@/i18n";

export function UsageSettingsSection({ title, detail, children, testId }: { title: string; detail?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section aria-label={title} data-testid={testId} className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-[13px] font-semibold text-foreground">{title}</h2>
        {detail ? <p className="text-xs text-muted-foreground">{detail}</p> : null}
      </div>
      <div className="flex flex-col divide-y divide-border rounded-xl border border-border bg-background">{children}</div>
    </section>
  );
}

export function useGatewayMemberUsage() {
  const auth = useDenAuth();
  const scope = useSyncExternalStore(subscribeGatewayUsageScope, readScope, readScope);
  const authorized = Boolean(auth.isSignedIn && scope.token && scope.organizationId && auth.verifiedIdentity?.organizationId === scope.organizationId);
  const query = useQuery({
    queryKey: [...gatewayUsageQueryPrefix, "member-usage", scope.generation, scope.organizationId, auth.verifiedIdentity?.principalId ?? null],
    enabled: authorized,
    queryFn: async ({ signal }) => {
      const organizationId = scope.organizationId;
      if (!organizationId) throw new Error(t("common.sign_in_and_select_an_organization_to"));
      const client = createDenClient({ baseUrl: scope.baseUrl, apiBaseUrl: scope.apiBaseUrl, token: scope.token });
      const data = await client.getGatewayMemberUsage(organizationId).catch((error: unknown) => {
        if (error instanceof DenApiError && error.status === 404) return null;
        throw error;
      });
      signal.throwIfAborted();
      if (readScope() !== scope) throw new Error(t("cloud.the_signed_in_organization_changed_reopen"));
      return data;
    },
    gcTime: 0,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: "always",
  });
  return { query, authorized, baseUrl: scope.baseUrl };
}

function Row({ children, testId }: { children: ReactNode; testId?: string }) {
  return <div data-testid={testId} className="flex items-center gap-3 px-3.5 py-2.5 text-[13px]">{children}</div>;
}

function Figure({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-3.5 py-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="truncate text-[15px] font-medium tabular-nums text-foreground">{value}</span>
      {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
    </div>
  );
}

function priceLine(price: GatewayListedPrice): string {
  const usd = (value: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  return t("cloud.in_out_per_1m_tokens", { usd: usd(price.input), usd_b: usd(price.output) });
}

export function GatewayMemberUsageSections({ memberUsage }: { memberUsage?: ReturnType<typeof useGatewayMemberUsage> } = {}) {
  return memberUsage ? <MemberUsageSections memberUsage={memberUsage} /> : <StandaloneMemberUsageSections />;
}

function StandaloneMemberUsageSections() {
  return <MemberUsageSections memberUsage={useGatewayMemberUsage()} />;
}

function MemberUsageSections({ memberUsage }: { memberUsage: ReturnType<typeof useGatewayMemberUsage> }) {
  const platform = usePlatform();
  const { query, authorized, baseUrl } = memberUsage;
  if (!authorized || query.data === null) return null;
  const openWeb = <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => platform.openLink(denDashboardUrl(baseUrl, "myUsage"))}>{t("cloud.open_my_usage_on_the_web")}</Button>;
  if (query.isPending) {
    return (
      <div role="status" aria-label={t("cloud.loading_your_usage")} className="flex flex-col gap-3" data-testid="gateway-member-usage-loading">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-20 w-full rounded-xl" />
      </div>
    );
  }
  if (!query.data) {
    return (
      <UsageSettingsSection title={t("cloud.past_30_days")} testId="gateway-member-usage">
        <div role="alert" className="flex items-center justify-between gap-3 px-3.5 py-3 text-[13px]">
          <span className="text-muted-foreground">{t("cloud.couldnt_load_your_usage")}</span>
          <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("common.try_again")}</Button>
        </div>
      </UsageSettingsSection>
    );
  }
  const { usage } = query.data;
  const metrics = gatewayMemberUsageMetrics(usage);
  const totals = gatewayMemberSeriesTotals(usage);
  const comparison = gatewayModelCostComparison(query.data);
  const measured = comparison.mix.measuredRequests;
  return (
    <>
      <UsageSettingsSection title={t("cloud.past_30_days")} detail={t("cloud.utc_to", { from: usage.from, to: usage.to })} testId="gateway-member-usage">
        <div className="grid grid-cols-2 divide-x divide-border sm:grid-cols-4" data-testid="gateway-member-usage-metrics">
          <Figure label={metrics.spendCoverage === "partial" ? t("cloud.partial_spend") : t("cloud.recorded_spend")} value={metrics.spendMicroUsd === null ? t("common.unknown") : formatGatewaySpend(metrics.spendMicroUsd)}
            detail={metrics.unpricedRequests ? t("cloud.without_a_price_yet", { unpriced_requests: metrics.unpricedRequests.toLocaleString(currentLocale()) }) : metrics.spendCoverage === "complete" ? t("cloud.approximate") : t("cloud.some_without_a_price_yet")} />
          <Figure label={t("cloud.requests")} value={metrics.requests === null ? "—" : metrics.requests.toLocaleString(currentLocale())} />
          <Figure label={t("cloud.tokens")} value={metrics.tokens.toLocaleString(currentLocale())} />
          <Figure label={t("cloud.top_model")} value={metrics.topModel?.label ?? t("cloud.none_yet")} />
        </div>
        {totals.map((row) => (
          <Row key={row.id} testId="gateway-member-usage-model">
            <span className="min-w-0 flex-1 truncate text-foreground">{row.label}</span>
            <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">{t("cloud.tokens_2", { tokens: row.tokens.toLocaleString(currentLocale()) })}</span>
            <span className="w-20 text-right tabular-nums text-foreground">{row.unpriced && !row.costMicroUsd ? t("common.unknown") : formatGatewaySpend(row.costMicroUsd)}</span>
          </Row>
        ))}
        {!totals.length ? <Row><span className="text-muted-foreground">{t("cloud.no_ai_gateway_requests_in_the_past")}</span></Row> : null}
      </UsageSettingsSection>
      <UsageSettingsSection title={t("cloud.models_you_can_use")} testId="gateway-member-usage-catalog"
        detail={measured ? t("cloud.not_your_spend_what_your_past_30") : t("cloud.listed_prices_for_the_models_shared_with")}>
        {comparison.rows.map((row) => (
          <Row key={`${row.model.providerName}:${row.model.seriesId}`} testId="gateway-member-usage-catalog-row">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-2">
                <span className="truncate text-foreground">{row.model.name}</span>
                {row.inUse ? <Badge variant="secondary">{t("cloud.used_in_past_30_days")}</Badge> : null}
              </span>
              <span className="truncate text-xs text-muted-foreground">{row.model.providerName}{row.model.price ? `: ${priceLine(row.model.price)}` : ""}</span>
            </span>
            <span className="shrink-0 text-right tabular-nums">
              {row.estimateMicroUsd === null ? <span className="text-xs text-muted-foreground">{t("cloud.no_listed_price")}</span>
                : measured ? <span className="flex flex-col"><span className="text-foreground">{formatGatewaySpend(row.estimateMicroUsd)}</span><span className="text-xs text-muted-foreground">{t("cloud.if_only_this_model")}</span></span> : null}
            </span>
          </Row>
        ))}
        {!comparison.rows.length ? <Row><span className="text-muted-foreground">{t("cloud.no_ai_gateway_models_are_shared_with")}</span></Row> : null}
      </UsageSettingsSection>
      <div className="-mt-4 flex justify-start">{openWeb}</div>
    </>
  );
}
