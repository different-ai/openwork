import type { ReactNode } from "react";
import { t } from "@/i18n";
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
      if (!organizationId) throw new Error(t("settings.usage.signin_select_org"));
      const client = createDenClient({ baseUrl: scope.baseUrl, apiBaseUrl: scope.apiBaseUrl, token: scope.token });
      const data = await client.getGatewayMemberUsage(organizationId).catch((error: unknown) => {
        if (error instanceof DenApiError && error.status === 404) return null;
        throw error;
      });
      signal.throwIfAborted();
      if (readScope() !== scope) throw new Error(t("settings.usage.org_changed"));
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
  return t("settings.usage.price_line", { input: usd(price.input), output: usd(price.output) });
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
  const openWeb = <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => platform.openLink(denDashboardUrl(baseUrl, "myUsage"))}>{t("settings.usage.open_my_usage")}</Button>;
  if (query.isPending) {
    return (
      <div role="status" aria-label={t("settings.usage.loading_your_usage")} className="flex flex-col gap-3" data-testid="gateway-member-usage-loading">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-20 w-full rounded-xl" />
      </div>
    );
  }
  if (!query.data) {
    return (
      <UsageSettingsSection title={t("settings.usage.past_30_days")} testId="gateway-member-usage">
        <div role="alert" className="flex items-center justify-between gap-3 px-3.5 py-3 text-[13px]">
          <span className="text-muted-foreground">{t("settings.usage.load_failed_short")}</span>
          <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("settings.usage.try_again")}</Button>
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
      <UsageSettingsSection title={t("settings.usage.past_30_days")} detail={t("settings.usage.utc_range", { from: usage.from, to: usage.to })} testId="gateway-member-usage">
        <div className="grid grid-cols-2 divide-x divide-border sm:grid-cols-4" data-testid="gateway-member-usage-metrics">
          <Figure label={t(metrics.spendCoverage === "partial" ? "settings.usage.partial_spend" : "settings.usage.recorded_spend")} value={metrics.spendMicroUsd === null ? t("settings.usage.unknown") : formatGatewaySpend(metrics.spendMicroUsd)}
            detail={metrics.unpricedRequests ? t("settings.usage.without_price_yet", { count: metrics.unpricedRequests.toLocaleString() }) : t(metrics.spendCoverage === "complete" ? "settings.usage.approximate" : "settings.usage.some_without_price")} />
          <Figure label={t("settings.usage.requests")} value={metrics.requests === null ? "—" : metrics.requests.toLocaleString()} />
          <Figure label={t("settings.usage.tokens")} value={metrics.tokens.toLocaleString()} />
          <Figure label={t("settings.usage.top_model")} value={metrics.topModel?.label ?? t("settings.usage.none_yet")} />
        </div>
        {totals.map((row) => (
          <Row key={row.id} testId="gateway-member-usage-model">
            <span className="min-w-0 flex-1 truncate text-foreground">{row.label}</span>
            <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">{t("settings.usage.tokens_count", { count: row.tokens.toLocaleString() })}</span>
            <span className="w-20 text-right tabular-nums text-foreground">{row.unpriced && !row.costMicroUsd ? t("settings.usage.unknown") : formatGatewaySpend(row.costMicroUsd)}</span>
          </Row>
        ))}
        {!totals.length ? <Row><span className="text-muted-foreground">{t("settings.usage.no_requests")}</span></Row> : null}
      </UsageSettingsSection>
      <UsageSettingsSection title={t("settings.usage.models_you_can_use")} testId="gateway-member-usage-catalog"
        detail={t(measured ? "settings.usage.cost_comparison_measured" : "settings.usage.cost_comparison_listed")}>
        {comparison.rows.map((row) => (
          <Row key={`${row.model.providerName}:${row.model.seriesId}`} testId="gateway-member-usage-catalog-row">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-2">
                <span className="truncate text-foreground">{row.model.name}</span>
                {row.inUse ? <Badge variant="secondary">{t("settings.usage.used_past_30_days")}</Badge> : null}
              </span>
              <span className="truncate text-xs text-muted-foreground">{row.model.providerName}{row.model.price ? `: ${priceLine(row.model.price)}` : ""}</span>
            </span>
            <span className="shrink-0 text-right tabular-nums">
              {row.estimateMicroUsd === null ? <span className="text-xs text-muted-foreground">{t("settings.usage.no_listed_price")}</span>
                : measured ? <span className="flex flex-col"><span className="text-foreground">{formatGatewaySpend(row.estimateMicroUsd)}</span><span className="text-xs text-muted-foreground">{t("settings.usage.if_only_model")}</span></span> : null}
            </span>
          </Row>
        ))}
        {!comparison.rows.length ? <Row><span className="text-muted-foreground">{t("settings.usage.no_models_shared")}</span></Row> : null}
      </UsageSettingsSection>
      <div className="-mt-4 flex justify-start">{openWeb}</div>
    </>
  );
}
