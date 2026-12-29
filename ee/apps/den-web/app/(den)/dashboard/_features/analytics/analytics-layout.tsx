"use client";

import Link from "next/link";
import { PublicPart, type Glyph } from "@openwork/ui/modules";
import type { ReactNode } from "react";
import { ArrowUpRight, BarChart3, Blocks, Bot, ScrollText } from "lucide-react";
import { DenButton } from "../../../_components/ui/button";
import { underlineTabClassName } from "../../../_components/ui/tabs";
import { DenPageHeader } from "../../../_components/ui/page-header";
import { AUTOMATION_CARD_CLASS, CARD_TITLE_CLASS, DASHBOARD_PAGE_CLASS } from "../../../_components/ui/dashboard-styles";
import { DenSkeleton } from "../../../_components/ui/skeleton";
import { RowListSkeleton } from "../computers/computer-rows";
import { getAnalyticsRoute, getLibraryUsageRoute, getWorkbotUsageRoute, getWorkflowRunsRoute } from "../../../_lib/den-org";
import { useOrgDashboard } from "../../_providers/org-dashboard-provider";
import { useLibraryUsageAvailable } from "../library-usage/use-library-usage";

type AnalyticsView = "adoption" | "library" | "workbot" | "workflows";

export const analyticsSurfaceClass = `analytics-surface ${AUTOMATION_CARD_CLASS}`;
export const analyticsPageClass = `${DASHBOARD_PAGE_CLASS} grid gap-6`;

export function AnalyticsPageHeader({ orgSlug, active, title, action, caption }: {
  orgSlug?: string | null; active: AnalyticsView;
  title: string; action?: ReactNode; caption?: ReactNode;
}) {
  const { orgContext } = useOrgDashboard();
  const libraryUsage = useLibraryUsageAvailable();
  const viewLink = (href: string) => ({ label, selected, Icon }: { label: string; selected: boolean; Icon: Glyph }) => (
    <Link href={href} aria-current={selected ? "page" : undefined}
      className={`-mb-px focus-visible:outline-offset-4 ${underlineTabClassName(selected)}`}>
      <Icon className="h-4 w-4" aria-hidden="true" />{label}
    </Link>
  );
  return <header className="grid gap-6">
    <div data-dashboard-flat-header>
      <DenPageHeader title={<PublicPart path="dashboard.usage.analytics.heading" value={{ label: "Analytics" }}>
        {({ label }) => label}
      </PublicPart>} size="compact" state={caption} action={action} className="break-words" />
      <span className="sr-only" data-analytics-view-title>{title}</span>
    </div>
    <nav aria-label="Analytics views" className="flex flex-wrap gap-x-6 border-b border-[var(--den-list-line)]">
      <PublicPart path="dashboard.usage.analytics.navigation.adoption" value={{ label: "Usage & adoption", selected: active === "adoption", Icon: BarChart3 }}>
        {viewLink(getAnalyticsRoute(orgSlug))}
      </PublicPart>
      {libraryUsage ? <PublicPart path="dashboard.usage.analytics.navigation.library" value={{ label: "Plugins & connectors", selected: active === "library", Icon: Blocks }}>
        {viewLink(getLibraryUsageRoute(orgSlug))}
      </PublicPart> : null}
      {libraryUsage && orgContext?.capabilities.workbot ? <PublicPart path="dashboard.usage.analytics.navigation.workbot" value={{ label: "Workbot", selected: active === "workbot", Icon: Bot }}>
        {viewLink(getWorkbotUsageRoute(orgSlug))}
      </PublicPart> : null}
      {active === "workflows" && orgContext?.capabilities.workflows && orgContext.entitlements.analytics ? (
        <PublicPart path="dashboard.usage.analytics.navigation.workflows" value={{ label: "Workflow Runs", selected: true, Icon: ScrollText }}>
          {viewLink(getWorkflowRunsRoute(orgSlug))}
        </PublicPart>
      ) : null}
    </nav>
  </header>;
}

export function AnalyticsEmptyState({ title, children, action, testId }: {
  title: string; children?: ReactNode; action?: ReactNode; testId?: string;
}) {
  return <div className="flex min-h-56 flex-col items-center justify-center px-6 py-10 text-center" data-testid={testId}>
    <h3 className={CARD_TITLE_CLASS}>{title}</h3>
    {children ? <div className="mt-2 max-w-md text-sm leading-6 text-[var(--dls-text-secondary)]">{children}</div> : null}
    {action ? <div className="mt-4">{action}</div> : null}
  </div>;
}

export function AnalyticsLoading({ label }: { label: string }) {
  return <PublicPart path="dashboard.usage.analytics.loading" value={{ label }}>
    {({ label }) => <div role="status" aria-label={label} className="grid gap-6">
      <div aria-hidden className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((index) => <div key={index} className={`${AUTOMATION_CARD_CLASS} p-4`}>
          <DenSkeleton className="h-4 w-24" /><DenSkeleton className="mt-3 h-8 w-16" /><DenSkeleton className="mt-2 h-4 w-32" />
        </div>)}
      </div>
      <RowListSkeleton rows={4} />
    </div>}
  </PublicPart>;
}

export function AnalyticsErrorState({ title, onRetry, retrying = false }: { title: string; onRetry: () => void; retrying?: boolean }) {
  return <div className={analyticsSurfaceClass} role="alert">
    <AnalyticsEmptyState title={title}
      action={<PublicPart path="dashboard.usage.analytics.retry" value={{ label: "Try again", disabled: retrying }}>
        {({ label }) => <DenButton type="button" variant="secondary" onClick={onRetry} disabled={retrying}>{retrying ? "Trying again…" : label}</DenButton>}
      </PublicPart>} />
  </div>;
}

export function AnalyticsAdoptionLink({ orgSlug }: { orgSlug?: string | null }) {
  return <Link href={getAnalyticsRoute(orgSlug)} className="inline-flex items-center gap-1 text-sm font-medium text-[var(--dls-text-primary)] hover:underline">
    View usage &amp; adoption<ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
  </Link>;
}
