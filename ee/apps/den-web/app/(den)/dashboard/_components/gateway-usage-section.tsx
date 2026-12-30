"use client";

import { Popover } from "@base-ui/react/popover";
import { PublicPart } from "@openwork/ui/modules";
import { gatewayExternalBudgetLabel, type GatewayExternalBudget } from "@openwork/types/den/gateway-usage-limits";
import { gatewaySpendCoverage, type GatewayUsageGroupBy, type GatewayUsageResponse } from "@openwork/types/den/gateway-usage";
import { Filter, Search } from "lucide-react";
import { useId, useState } from "react";
import { DenBadge } from "../../_components/ui/badge";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { AUTOMATION_CARD_CLASS, SECTION_TITLE_CLASS } from "../../_components/ui/dashboard-styles";
import { DenInput } from "../../_components/ui/input";
import { DenNotice } from "../../_components/ui/notice";
import { DenCheckbox } from "../../_components/ui/checkbox";
import { DenSkeleton } from "../../_components/ui/skeleton";
import { DenSelect } from "../../_components/ui/select";
import { formatUsageCost, StackedDailyChart } from "../_features/analytics/stacked-daily-chart";
import { useSeriesColors } from "../_features/analytics/use-series-colors";
import { useGatewayUsage } from "./gateway-usage-data";
import { GatewayUsageCoverageNotice } from "./gateway-usage-coverage-notice";

export function ExternalBudgetRows({ budgets, inactiveIds = [], inset = false }: { budgets: GatewayExternalBudget[]; inactiveIds?: string[]; inset?: boolean }) {
  if (!budgets.length) return null;
  const padding = inset ? "px-4" : "";
  return <div className="border-t border-[var(--den-list-line)]" data-testid="external-budget-rows">
    <p className={`${padding} pt-2 text-[12px] font-medium`}>Excluded from OpenWork limits</p>
    <ul className="divide-y divide-[var(--den-list-line)]">
      {budgets.map((budget) => <li key={budget.providerId} className={`${padding} flex min-h-10 flex-wrap items-center justify-between gap-2 py-2 text-[13px]`}>
        {budget.portalUrl ? <a href={budget.portalUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">{budget.providerName}</a> : <span>{budget.providerName}</span>}
        <span className="text-[color:var(--dls-text-secondary)]">{gatewayExternalBudgetLabel(budget)}{inactiveIds.includes(budget.providerId) ? "; OpenWork limit inactive" : ""}</span>
      </li>)}
    </ul>
  </div>;
}

export function initialUsageMetric(usage: Pick<GatewayUsageResponse["usage"], "totalCostMicroUsd">): "tokens" | "cost" {
  return usage.totalCostMicroUsd > 0 ? "cost" : "tokens";
}

export function GatewayCostGuide() {
  return <PublicPart path="dashboard.usage.costGuide" value={{ label: "How costs are recorded" }}>
    {({ label }) => <a href="https://openworklabs.com/docs/ai-gateway/token-costs" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-[color:var(--dls-text-primary)]">{label}</a>}
  </PublicPart>;
}

export function GatewayUsageSection({ orgId }: { orgId: string }) {
  const id = useId();
  const [groupBy, setGroupBy] = useState<GatewayUsageGroupBy>("model");
  const [chosenMetric, setMetric] = useState<"tokens" | "cost" | null>(null);
  const [filterIds, setFilterIds] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const query = useGatewayUsage(orgId, groupBy, filterIds);
  const loading = query.isPending || query.isFetching || query.isPlaceholderData;
  const usage = !loading && !query.isError ? query.data : undefined;
  const noTeams = groupBy === "team" && usage?.emptyReason === "no_teams";
  const filterKind = groupBy === "model" ? "providers" : groupBy === "team" ? "teams" : "people";
  const selectedLabel = filterIds.length === 1 ? (groupBy === "model" ? "provider" : groupBy === "team" ? "team" : "person") : filterKind;
  const options = query.data?.filterOptions;
  const matches = options?.filter((option) => option.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  if (chosenMetric === null && usage) setMetric(initialUsageMetric(usage));
  const isCost = (chosenMetric ?? "tokens") === "cost";
  const coverage = usage ? gatewaySpendCoverage(usage) : null;
  const unknownCost = isCost && coverage === "unknown";
  const partialCost = isCost && coverage === "partial";
  const valueLabel = isCost
    ? (groupBy === "team" ? "Recorded team cost (USD)" : "Recorded cost (USD)")
    : (groupBy === "team" ? "Team-attributed tokens" : "Reported tokens");
  const chartSeries = usage
    ? usage.series.filter((series) => usage.daily.some((day) => isCost
      ? typeof day.costValues[series.id] === "number"
      : (day.values[series.id] ?? 0) > 0))
    : [];
  const colors = useSeriesColors(usage?.series.map((series) => series.id) ?? [], `${orgId}:${groupBy}`);
  const chartDays = usage?.daily.map((day) => ({
    date: day.date,
    total: isCost
      ? (day.totalCostMicroUsd === 0 && Object.values(day.costValues).some((value) => value === null) ? null : day.totalCostMicroUsd)
      : day.totalTokens,
    values: isCost ? day.costValues : Object.fromEntries(Object.entries(day.values).filter(([, value]) => value > 0)),
  }));

  return (
    <section aria-labelledby={`${id}-heading`} className="mb-10 min-w-0" data-testid="gateway-usage">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <PublicPart path="dashboard.usage.gateway.heading" value={{ label: "Usage" }}>
          {({ label }) => <h2 id={`${id}-heading`} className={SECTION_TITLE_CLASS}>{label}</h2>}
        </PublicPart>
        <p className="text-[12px] text-[color:var(--dls-text-secondary)]">Last 31 days (UTC)</p>
      </div>
      <div className={`${AUTOMATION_CARD_CLASS} min-w-0 p-4`}>
        <div className="flex flex-wrap items-end justify-between gap-5">
          <div className="min-w-0">
            <p className="text-[12px] text-[color:var(--dls-text-secondary)]">{valueLabel}</p>
            {usage ? <p className="mt-1 break-words text-3xl font-semibold tracking-tight text-[color:var(--dls-text-primary)] tabular-nums">{noTeams ? "Not available" : isCost ? (unknownCost ? "Unknown" : formatUsageCost(usage.totalCostMicroUsd)) : usage.totalTokens.toLocaleString()}{partialCost && !noTeams ? <DenBadge className="ml-2 align-middle">Partial</DenBadge> : null}</p>
              : loading ? <PublicPart path="dashboard.usage.gateway.loading" value={{ label: "Loading usage" }}>
                {({ label }) => <div role="status" aria-label={label}><DenSkeleton className="mt-1 h-8 w-28" /></div>}
              </PublicPart> : <p role="status" className="mt-2 text-[13px] text-[color:var(--dls-text-secondary)]">Usage unavailable</p>}
            {partialCost && !noTeams ? <p data-testid="gateway-usage-partial-cost" className="mt-1 text-[12px] text-[color:var(--dls-text-secondary)]">{usage?.unpricedRequests ? `Leaves out ${usage.unpricedRequests.toLocaleString()} ${usage.unpricedRequests === 1 ? "request" : "requests"} without a price.` : "Leaves out requests without a price."}</p> : null}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <span id={`${id}-metric-label`} className="text-[12px] text-[color:var(--dls-text-secondary)]">Show</span>
              <div role="group" aria-labelledby={`${id}-metric-label`} className="flex h-8 items-center gap-0.5 rounded-lg bg-[var(--dls-hover)] p-0.5">
                <PublicPart path="dashboard.usage.gateway.tokens" value={{ label: "Tokens", selected: !isCost }}>
                  {({ label }) => <button type="button" aria-pressed={!isCost} onClick={() => setMetric("tokens")} className={`h-full rounded-md px-3 text-[12px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-[var(--dls-text-secondary)] ${!isCost ? "bg-[var(--dls-surface)] text-[color:var(--dls-text-primary)]" : "text-[color:var(--dls-text-secondary)] hover:text-[color:var(--dls-text-primary)]"}`}>{label}</button>}
                </PublicPart>
                <PublicPart path="dashboard.usage.gateway.cost" value={{ label: "Cost", selected: isCost }}>
                  {({ label }) => <button type="button" aria-pressed={isCost} onClick={() => setMetric("cost")} className={`h-full rounded-md px-3 text-[12px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-[var(--dls-text-secondary)] ${isCost ? "bg-[var(--dls-surface)] text-[color:var(--dls-text-primary)]" : "text-[color:var(--dls-text-secondary)] hover:text-[color:var(--dls-text-primary)]"}`}>{label}</button>}
                </PublicPart>
              </div>
            </div>
            <PublicPart path="dashboard.usage.gateway.group" value={{ label: "Group By", group: groupBy }}>
              {({ label }) => <div className="flex items-center gap-2">
                <label htmlFor={`${id}-group`} className="text-[12px] text-[color:var(--dls-text-secondary)]">{label}</label>
                <DenSelect id={`${id}-group`} aria-label={label} size="sm" className="w-32" value={groupBy} onChange={(event) => {
                  const value = event.target.value;
                  if (value !== "model" && value !== "team" && value !== "person") return;
                  setGroupBy(value);
                  setFilterIds([]);
                  setSearch("");
                  setFilterOpen(false);
                }}>
                  <option value="model">Model</option>
                  <option value="team">Team</option>
                  <option value="person">Person</option>
                </DenSelect>
              </div>}
            </PublicPart>
            <Popover.Root open={filterOpen} onOpenChange={(open) => { setFilterOpen(open); if (!open) setSearch(""); }}>
              <PublicPart path="dashboard.usage.gateway.filter" value={{ label: "Filter", Icon: Filter, disabled: noTeams }}>
                {({ label, Icon }) => <Popover.Trigger type="button" disabled={noTeams} className={buttonVariants({ variant: "secondary", size: "sm", className: "focus-visible:outline-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed disabled:opacity-50" })} aria-label={`${label} by ${filterKind}${filterIds.length ? `, ${filterIds.length} selected` : ", all included"}`}>
                  <Icon className="size-3.5" aria-hidden="true" />
                  {label}
                  {!noTeams && filterIds.length > 0 ? <DenBadge>{filterIds.length}</DenBadge> : null}
                </Popover.Trigger>}
              </PublicPart>
              <Popover.Portal>
                <Popover.Positioner side="bottom" align="end" sideOffset={8} className="z-50">
                  <Popover.Popup className="max-h-[calc(100dvh-2rem)] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-2xl border border-gray-200 bg-white p-4 text-gray-900 outline-none">
                    <div className="mb-3 flex items-center justify-between gap-3">
                      <Popover.Title className="text-sm font-semibold">Filter by {filterKind}</Popover.Title>
                      <DenButton variant="ghost" size="sm" disabled={!filterIds.length} onClick={() => setFilterIds([])}>Clear</DenButton>
                    </div>
                    <Popover.Description className="mb-3 text-xs text-gray-500">Select one or more {filterKind}. No selection includes all.</Popover.Description>
                    <PublicPart path="dashboard.usage.gateway.search" value={{ placeholder: `Search ${filterKind}...` }}>
                      {({ placeholder }) => <DenInput type="search" icon={Search} aria-label={`Search ${filterKind}`} placeholder={placeholder} value={search} onChange={(event) => setSearch(event.target.value)} />}
                    </PublicPart>
                    <fieldset className="mt-3 max-h-64 overflow-y-auto">
                      <legend className="sr-only">Included {filterKind}</legend>
                      {matches?.map((option) => <label key={option.id} className="flex cursor-pointer items-start gap-3 rounded-lg px-2 py-2.5 text-sm hover:bg-gray-50">
                        <DenCheckbox checked={filterIds.includes(option.id)} aria-label={option.label} onCheckedChange={(checked) => {
                          setFilterIds((current) => checked ? [...current, option.id] : current.filter((value) => value !== option.id));
                        }} />
                        <span className="min-w-0 break-words">{option.label}</span>
                      </label>)}
                      {!options ? (query.isError ? <p role="status" className="px-2 py-4 text-xs text-gray-500">Filter options unavailable. Retry usage below.</p> : <div role="status" aria-label="Loading filters"><DenSkeleton className="h-8 w-full" /></div>)
                        : matches?.length === 0 ? <p role="status" className="px-2 py-4 text-xs text-gray-500">{options.length ? `No ${filterKind} match your search.` : `No ${filterKind} available.`}</p> : null}
                    </fieldset>
                    <div className="mt-3 flex justify-end border-t border-gray-100 pt-3">
                      <Popover.Close className={buttonVariants({ variant: "secondary", size: "sm" })}>Done</Popover.Close>
                    </div>
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          </div>
        </div>

        {!noTeams ? <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[color:var(--dls-text-secondary)]">
          <p>{filterIds.length ? `${filterIds.length} ${selectedLabel} selected` : `All ${filterKind}`}</p>
          {filterIds.length > 0 ? <DenButton variant="ghost" size="sm" onClick={() => setFilterIds([])}>Clear filters</DenButton> : null}
        </div> : null}
        {groupBy === "team" && !noTeams ? <p className="mt-2 max-w-3xl text-[12px] leading-5 text-[color:var(--dls-text-secondary)]">Usage is grouped by current team membership. People in multiple teams are counted in each, so team totals can exceed model or person totals.</p> : null}

        <div className="mt-6" aria-busy={loading}>
          {loading ? <PublicPart path="dashboard.usage.gateway.chartLoading" value={{ label: "Loading daily usage" }}>
            {({ label }) => <div role="status" aria-label={label}><DenSkeleton className="min-h-64 w-full" /></div>}
          </PublicPart>
            : query.isError ? <div className="grid min-h-64 content-center justify-items-start gap-4">
              <DenNotice tone="error" message={query.error.message} />
              <DenButton variant="secondary" size="sm" onClick={() => void query.refetch()}>Retry usage</DenButton>
            </div>
              : noTeams ? <div role="status" className="flex min-h-64 flex-col items-center justify-center gap-2 text-center">
                <p className="text-[14px] font-medium text-[color:var(--dls-text-primary)]">No teams yet</p>
                <p className="max-w-md text-[13px] text-[color:var(--dls-text-secondary)]">Create a team to view usage grouped by team, or switch Group By to Model or Person.</p>
              </div>
                : usage && chartDays ? <PublicPart path="dashboard.usage.gateway.chart" value={{ group: groupBy, metric: isCost ? "cost" : "tokens" }}>
                  <StackedDailyChart daily={chartDays} series={chartSeries} colors={colors} valueLabel={valueLabel} valueFormat={isCost ? "usd" : "tokens"} emptyLabel={isCost ? (unknownCost ? "Cost estimates are not available for these requests yet." : "No recorded cost in this period for the selected filters.") : filterIds.length ? "No reported tokens match these filters." : "No reported Gateway tokens in this period."} />
                </PublicPart> : null}
        </div>
        {usage && !noTeams && !isCost ? <GatewayUsageCoverageNotice usage={usage} /> : null}
        {isCost ? <div role="note" className="mt-5 text-[12px] leading-5 text-[color:var(--dls-text-secondary)]">
          <p><GatewayCostGuide /></p>
        </div> : null}
      </div>
    </section>
  );
}
