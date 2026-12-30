/** @jsxImportSource react */
import { CircleCheck, CloudOff, Filter } from "lucide-react";
import { Link } from "react-router";

import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { currentLocale, t } from "@/i18n";
import { cn } from "@/lib/utils";
import { requestMemberActivityRefresh } from "@/react-app/kernel/activity-types";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

export function ActivityLoading({ compact = false }: { compact?: boolean }) {
  const widths = compact ? ["w-44", "w-36", "w-48"] : ["w-58", "w-50", "w-65"];
  const details = ["w-31", "w-26", "w-37"];
  return (
    <PublicPart path="activity.status.loading" value={{ label: t("activity.title"), surface: compact ? "panel" : "page" }}>
      {({ label }) => (
        <div data-activity-loading aria-busy="true" aria-label={label} className={compact ? "px-1.5 pb-1.5" : undefined}>
          {widths.map((width, row) => (
            <div key={row} className={cn("flex items-center px-3", compact ? "h-8.5 gap-2.5 px-2" : "h-13 gap-3")} aria-hidden="true">
              <Skeleton className={cn("shrink-0 rounded-full motion-reduce:animate-none", compact ? "size-3.5" : "size-6")} />
              <span className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Skeleton className={cn("h-2.5 max-w-full motion-reduce:animate-none", width)} />
                {!compact ? <Skeleton className={cn("h-2 max-w-full motion-reduce:animate-none", details[row])} /> : null}
              </span>
              <Skeleton className="h-2 w-6 shrink-0 motion-reduce:animate-none" />
              {!compact ? <span className="flex w-18 shrink-0 justify-end">{row < 2 ? <Skeleton className="h-2.5 w-10 motion-reduce:animate-none" /> : null}</span> : null}
            </div>
          ))}
        </div>
      )}
    </PublicPart>
  );
}

function verifiedTime(verifiedAt: number, now: number) {
  const verified = new Date(verifiedAt);
  const sameDay = verified.toDateString() === new Date(now).toDateString();
  return verified.toLocaleString(currentLocale(), sameDay
    ? { hour: "numeric", minute: "2-digit" }
    : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function ActivityRefreshError({ verifiedAt, now, compact = false }: { verifiedAt: number | null; now: number; compact?: boolean }) {
  const message = verifiedAt === null
    ? t("activity.refresh_failed")
    : t("activity.refresh_failed_since", { time: verifiedTime(verifiedAt, now) });
  return (
    <PublicPart path="activity.status.refreshError" value={{ Icon: CloudOff, surface: compact ? "panel" : "page", previouslyVerified: verifiedAt !== null }}>
      {({ Icon }) => (
        <div role="status" data-activity-refresh-error className={cn("flex items-center rounded-lg bg-muted/60", compact ? "mx-1.5 mb-1 min-h-9 gap-2.5 px-2" : "min-h-10 gap-3 px-3")}>
          <span aria-hidden="true" className={cn("flex shrink-0 items-center justify-center text-muted-foreground", compact ? "size-3.5" : "size-6")}>
            <Icon className="size-3.5" strokeWidth={1.5} />
          </span>
          <span className="min-w-0 flex-1 text-sm">{message}</span>
          <PublicPart path="activity.status.refreshError.retry" value={{ label: t("activity.retry"), invoke: requestMemberActivityRefresh }}>
            {({ label, invoke }) => (
              <Button variant="ghost" size="xs" className="min-w-18 shrink-0 justify-end px-0 font-medium" onClick={invoke}>{label}</Button>
            )}
          </PublicPart>
        </div>
      )}
    </PublicPart>
  );
}

export function ActivityNoMatches({ kind, onShowAll }: { kind: "skill" | "plugin" | "connection"; onShowAll: () => void }) {
  const noMatches = { skill: t("activity.no_matches_skill"), plugin: t("activity.no_matches_plugin"), connection: t("activity.no_matches_connection") };
  return (
    <PublicPart path="activity.status.noMatches" value={{ label: noMatches[kind], Icon: Filter, kind }}>
      {({ label, Icon }) => (
        <div data-activity-no-matches className="flex min-h-13 items-center gap-3 px-3">
          <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Icon className="size-3.5" strokeWidth={1.5} />
          </span>
          <span className="min-w-0 flex-1 text-sm">{label}</span>
          <PublicPart path="activity.status.noMatches.showAll" value={{ label: t("activity.show_all"), invoke: onShowAll }}>
            {({ label, invoke }) => <Button variant="ghost" size="xs" className="shrink-0 justify-end px-0 font-medium" onClick={invoke}>{label}</Button>}
          </PublicPart>
        </div>
      )}
    </PublicPart>
  );
}

export function ActivityNothingShared({ compact = false, onNavigate }: { compact?: boolean; onNavigate?: () => void }) {
  return (
    <PublicPart path="activity.status.nothingShared" value={{ label: t("activity.nothing_shared"), surface: compact ? "panel" : "page" }}>
      {({ label, surface }) => (
        <div data-activity-nothing-shared className={cn("flex items-center", compact ? "mx-1.5 mb-1.5 h-9 gap-2.5 px-2" : "min-h-13 gap-3 px-3")}>
          <span className={cn("min-w-0 flex-1 text-sm", compact ? "text-muted-foreground" : undefined)}>{label}</span>
          <PublicPart path="activity.status.nothingShared.browse" value={{ label: t("activity.browse_library"), surface }}>
            {({ label }) => (
              <Link to="/extensions" onClick={onNavigate} className={cn(buttonVariants({ variant: "ghost", size: "xs" }), "shrink-0 justify-end px-0 font-medium")}>
                {label}
              </Link>
            )}
          </PublicPart>
        </div>
      )}
    </PublicPart>
  );
}

export function ActivityCaughtUp() {
  return (
    <PublicPart path="activity.status.caughtUp" value={{ label: t("activity.caught_up"), Icon: CircleCheck }}>
      {({ label, Icon }) => (
        <div data-activity-caught-up className="flex h-8.5 items-center gap-2.5 px-2 text-sm">
          <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.5} />
          {label}
        </div>
      )}
    </PublicPart>
  );
}
