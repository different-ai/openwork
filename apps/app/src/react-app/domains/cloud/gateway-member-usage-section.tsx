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
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useDenAuth } from "./den-auth-provider";
import { gatewayUsageQueryPrefix } from "./gateway-usage-state";
import { currentLocale } from "@/i18n";

export function UsageSettingsSection({ title, detail, children, testId }: { title: string; detail?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section aria-label={title} data-testid={testId} className="flex flex-col gap-2.5">
      <div className="flex flex-col gap-0.5">
        <h2 className="text-[13px] font-semibold text-foreground">{title}</h2>
        {detail ? (
          <PublicPart path="settings.usage.section.detail" value={{}}>
            <p className="text-xs text-muted-foreground">{detail}</p>
          </PublicPart>
        ) : null}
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
      if (!organizationId) throw new Error("Sign in and select an organization to view your usage.");
      const client = createDenClient({ baseUrl: scope.baseUrl, apiBaseUrl: scope.apiBaseUrl, token: scope.token });
      const data = await client.getGatewayMemberUsage(organizationId).catch((error: unknown) => {
        if (error instanceof DenApiError && error.status === 404) return null;
        throw error;
      });
      signal.throwIfAborted();
      if (readScope() !== scope) throw new Error("The signed-in organization changed. Reopen usage.");
      return data;
    },
    gcTime: 0,
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: "always",
  });
  return { query, authorized, baseUrl: scope.baseUrl };
}

const rowClass = "flex items-center gap-3 px-3.5 py-2.5 text-[13px]";

function Figure({ metric, label, value, detail }: { metric: "spend" | "requests" | "tokens" | "model"; label: string; value: string; detail?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-3.5 py-3">
      <PublicPart path="settings.usage.member.metric" value={{ metric }}>
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className="truncate text-[15px] font-medium tabular-nums text-foreground">{value}</span>
        {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
      </PublicPart>
    </div>
  );
}

function priceLine(price: GatewayListedPrice): string {
  const usd = (value: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
  return `${usd(price.input)} in, ${usd(price.output)} out per 1M tokens`;
}

export function GatewayMemberUsageSections() {
  const platform = usePlatform();
  const { query, authorized, baseUrl } = useGatewayMemberUsage();
  if (!authorized || query.data === null) return null;
  if (query.isPending) {
    return (
      <PublicPart path="settings.usage.member.loading" value={{}}>
        <div role="status" aria-label="Loading your usage" className="flex flex-col gap-3" data-testid="gateway-member-usage-loading">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-20 w-full rounded-xl" />
        </div>
      </PublicPart>
    );
  }
  if (!query.data) {
    return (
      <PublicPart path="settings.usage.member" value={{ label: "Past 30 days" }}>
        {({ label }) => <UsageSettingsSection title={label} testId="gateway-member-usage">
          <div role="alert" className="flex items-center justify-between gap-3 px-3.5 py-3 text-[13px]">
            <span className="text-muted-foreground">Couldn’t load your usage.</span>
            <PublicPart path="settings.usage.member.retry" value={{ label: "Try again", disabled: query.isFetching }}>
              {({ label: retry }) => <Button size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{retry}</Button>}
            </PublicPart>
          </div>
        </UsageSettingsSection>}
      </PublicPart>
    );
  }
  const { usage } = query.data;
  const metrics = gatewayMemberUsageMetrics(usage);
  const totals = gatewayMemberSeriesTotals(usage);
  const comparison = gatewayModelCostComparison(query.data);
  const measured = comparison.mix.measuredRequests;
  return (
    <>
      <PublicPart path="settings.usage.member" value={{ label: "Past 30 days" }}>
        {({ label }) => (
          <UsageSettingsSection title={label} detail={`UTC, ${usage.from} to ${usage.to}`} testId="gateway-member-usage">
            <div className="grid grid-cols-2 divide-x divide-border sm:grid-cols-4" data-testid="gateway-member-usage-metrics">
              <Figure metric="spend" label={metrics.spendCoverage === "partial" ? "Partial spend" : "Recorded spend"} value={metrics.spendMicroUsd === null ? "Unknown" : formatGatewaySpend(metrics.spendMicroUsd)}
                detail={metrics.unpricedRequests ? `${metrics.unpricedRequests.toLocaleString(currentLocale())} without a price yet` : metrics.spendCoverage === "complete" ? "Approximate" : "Some without a price yet"} />
              <Figure metric="requests" label="Requests" value={metrics.requests === null ? "—" : metrics.requests.toLocaleString(currentLocale())} />
              <Figure metric="tokens" label="Tokens" value={metrics.tokens.toLocaleString(currentLocale())} />
              <Figure metric="model" label="Top model" value={metrics.topModel?.label ?? "None yet"} />
            </div>
            {totals.map((row) => (
              <PublicPart key={row.id} path="settings.usage.member.model" value={{}}>
                <div className={rowClass} data-testid="gateway-member-usage-model">
                  <span className="min-w-0 flex-1 truncate text-foreground">{row.label}</span>
                  <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">{row.tokens.toLocaleString(currentLocale())} tokens</span>
                  <span className="w-20 text-right tabular-nums text-foreground">{row.unpriced && !row.costMicroUsd ? "Unknown" : formatGatewaySpend(row.costMicroUsd)}</span>
                </div>
              </PublicPart>
            ))}
            {!totals.length ? (
              <PublicPart path="settings.usage.member.empty" value={{ label: "No AI Gateway requests in the past 30 days." }}>
                {({ label: empty }) => <div className={rowClass}><span className="text-muted-foreground">{empty}</span></div>}
              </PublicPart>
            ) : null}
          </UsageSettingsSection>
        )}
      </PublicPart>
      <PublicPart path="settings.usage.catalog" value={{ label: "Models you can use" }}>
        {({ label }) => (
          <UsageSettingsSection title={label} testId="gateway-member-usage-catalog"
            detail={measured ? "Not your spend: what your past 30 days would have cost if all of it ran on each model, at listed prices" : "Listed prices for the models shared with you"}>
            {comparison.rows.map((row) => (
              <PublicPart key={`${row.model.providerName}:${row.model.seriesId}`} path="settings.usage.catalog.item" value={{}}>
                <div className={rowClass} data-testid="gateway-member-usage-catalog-row">
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-foreground">{row.model.name}</span>
                      {row.inUse ? (
                        <PublicPart path="settings.usage.catalog.recent" value={{ label: "Used in past 30 days" }}>
                          {({ label: recent }) => <Badge variant="secondary">{recent}</Badge>}
                        </PublicPart>
                      ) : null}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">{row.model.providerName}{row.model.price ? `: ${priceLine(row.model.price)}` : ""}</span>
                  </span>
                  <span className="shrink-0 text-right tabular-nums">
                    {row.estimateMicroUsd === null ? <span className="text-xs text-muted-foreground">No listed price</span>
                      : measured ? <span className="flex flex-col"><span className="text-foreground">{formatGatewaySpend(row.estimateMicroUsd)}</span><span className="text-xs text-muted-foreground">if only this model</span></span> : null}
                  </span>
                </div>
              </PublicPart>
            ))}
            {!comparison.rows.length ? (
              <PublicPart path="settings.usage.catalog.empty" value={{ label: "No AI Gateway models are shared with you yet." }}>
                {({ label: empty }) => <div className={rowClass}><span className="text-muted-foreground">{empty}</span></div>}
              </PublicPart>
            ) : null}
          </UsageSettingsSection>
        )}
      </PublicPart>
      <div className="-mt-4 flex justify-start">
        <PublicPart path="settings.usage.member.openWeb" value={{ label: "Open My Usage on the web" }}>
          {({ label }) => <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => platform.openLink(denDashboardUrl(baseUrl, "myUsage"))}>{label}</Button>}
        </PublicPart>
      </div>
    </>
  );
}
