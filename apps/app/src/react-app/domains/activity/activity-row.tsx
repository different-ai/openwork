/** @jsxImportSource react */
import { LayoutGrid, LockKeyhole, Minus, Package, Plug, Plus, RefreshCw, ScrollText, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import { Button, buttonVariants } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { currentLocale, t } from "@/i18n";
import { cn } from "@/lib/utils";
import { resolveExtensionIconUrl } from "@/react-app/design-system/extension-icon-src";
import { IconImage } from "@/react-app/design-system/icon-image";
import { ProviderIcon } from "@/react-app/design-system/provider-icon";
import type { ActivityBaseline, ActivityResource, MemberActivityEntry } from "@/react-app/kernel/activity-types";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import type { ActivityFeedItem } from "./use-activity-feed";

export function activityLabel(entry: MemberActivityEntry, compact: boolean) {
  const { resource } = entry;
  const label = resource.label;
  if (entry.change === "unavailable") return t(compact ? "activity.compact_unavailable" : "activity.unavailable", { label });
  if (entry.change === "updated") {
    if (compact) return t("activity.compact_updated", { label });
    return t(resource.kind === "skill" ? "activity.new_version" : "activity.updated", { label });
  }
  if (resource.kind === "connection" || resource.kind === "provider") {
    return t(compact ? "activity.compact_ready" : "activity.ready_to_use", { label });
  }
  if (resource.kind === "plugin" && resource.marketplaceName) {
    return t(compact ? "activity.compact_added_to" : "activity.added_to_marketplace", { label, marketplace: resource.marketplaceName });
  }
  return t(compact ? "activity.compact_shared" : "activity.shared_with_you", { label });
}

function activityDetail(entry: MemberActivityEntry) {
  const { resource } = entry;
  if (entry.change !== "unavailable") {
    if (resource.kind === "skill" && resource.pluginName) return t("activity.skill_in_plugin", { plugin: resource.pluginName });
    if (resource.kind === "plugin" && resource.skillCount) return t("activity.plugin_skills", { count: resource.skillCount });
    if (resource.kind === "connection" && entry.change === "available") return t("activity.connected_by_org");
  }
  return t(RESOURCE_KIND[resource.kind]);
}

export function baselineLabel(baseline: ActivityBaseline) {
  return t("activity.baseline", { count: baseline.labels.length });
}

function baselineDetail(baseline: ActivityBaseline) {
  const shown = baseline.labels.slice(0, 3);
  const items = shown.join(t("activity.list_separator"));
  const more = baseline.labels.length - shown.length;
  return more > 0 ? t("activity.baseline_list_more", { items, count: more }) : items;
}

export function formatActivityTime(timestamp: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000));
  if (minutes === 0) return t("activity.just_now");
  if (minutes < 60) return t("activity.minutes", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("activity.hours", { count: hours });
  const days = Math.floor(hours / 24);
  if (days === 1) return t("activity.yesterday");
  if (days < 7) return new Date(timestamp).toLocaleDateString(currentLocale(), { weekday: "short" });
  return new Date(timestamp).toLocaleDateString(currentLocale(), { month: "short", day: "numeric" });
}

function ObservedTime({ timestamp, now, compact = false }: { timestamp: number; now: number; compact?: boolean }) {
  const label = t("activity.observed_at", { time: new Date(timestamp).toLocaleString(currentLocale()) });
  return (
    <PublicPart path="activity.row.time" value={{ surface: compact ? "panel" : "page" }}>
      {compact ? (
        <time dateTime={new Date(timestamp).toISOString()} aria-label={label} title={label} className="shrink-0 text-[11px] text-muted-foreground/70">{formatActivityTime(timestamp, now)}</time>
      ) : (
        <Tooltip>
          <TooltipTrigger render={<time dateTime={new Date(timestamp).toISOString()} aria-label={label} tabIndex={0} />} className="w-16 shrink-0 rounded-sm text-right text-xs text-muted-foreground/70 outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {formatActivityTime(timestamp, now)}
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      )}
    </PublicPart>
  );
}

function UnreadDot({ unread }: { unread: boolean }) {
  return (
    <span className="flex size-1.5 shrink-0 items-center justify-center">
      {unread ? (
        <PublicPart path="activity.row.unread" value={{ label: t("activity.unread") }}>
          {({ label }) => <span data-activity-unread aria-label={label} role="img" className="size-1.5 rounded-full bg-sidebar-primary" />}
        </PublicPart>
      ) : null}
    </span>
  );
}

const KIND_ICON: Record<ActivityResource["kind"], LucideIcon> = {
  provider: Plug,
  skill: ScrollText,
  plugin: Package,
  connection: Plug,
};

function ResourceMark({ entry, compact }: { entry: MemberActivityEntry; compact: boolean }) {
  const { resource } = entry;
  const removed = entry.change === "unavailable";
  const ChangeIcon = entry.change === "available" ? Plus : entry.change === "updated" ? RefreshCw : Minus;
  if (compact && (!resource.serviceId || removed)) {
    return (
      <PublicPart path="activity.row.mark" value={{ kind: resource.kind, change: entry.change, Icon: ChangeIcon }}>
        {({ Icon }) => <Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground/70" strokeWidth={1.5} />}
      </PublicPart>
    );
  }
  const KindIcon = removed ? LockKeyhole : KIND_ICON[resource.kind];
  const fallback = (
    <PublicPart path="activity.row.mark" value={{ kind: resource.kind, change: entry.change, Icon: KindIcon }}>
      {({ Icon }) => <Icon className="size-3.5" strokeWidth={1.5} />}
    </PublicPart>
  );
  return (
    <span aria-hidden="true" className={cn("flex shrink-0 items-center justify-center text-muted-foreground", compact ? "size-3.5" : "size-6 rounded-full", !compact && (removed || !resource.serviceId) && "bg-muted")}>
      {!removed && resource.serviceId ? (
        <PublicPart path="activity.row.service" value={{ kind: resource.kind }}>
          {resource.kind === "provider"
            ? <ProviderIcon providerId={resource.serviceId} providerName={resource.label} />
            : <IconImage src={resolveExtensionIconUrl({ iconSlug: resource.serviceId })} size={compact ? 14 : 16} fallback={fallback} />}
        </PublicPart>
      ) : fallback}
    </span>
  );
}

const RESOURCE_ACTION: Record<ActivityResource["kind"], string> = {
  provider: "activity.open",
  skill: "activity.open",
  plugin: "activity.browse",
  connection: "activity.open",
};

const RESOURCE_KIND: Record<ActivityResource["kind"], string> = {
  provider: "activity.kind_provider", skill: "activity.kind_skill", plugin: "activity.kind_plugin", connection: "activity.kind_connection",
};

const ACTION_LAYOUT = "min-w-18 shrink-0 justify-end px-0 font-medium";

export function canTrySkill(entry: MemberActivityEntry) {
  return entry.resource.kind === "skill" && entry.change === "available"
    && Boolean(entry.resource.skillSlug && entry.resource.capability);
}

export type ActivityRowProps = {
  item: ActivityFeedItem;
  now: number;
  compact?: boolean;
  onResourceOpen?: () => void;
  onTrySkill?: (resource: ActivityResource) => void;
};

export function ActivityRow({ item, now, compact = false, onResourceOpen, onTrySkill }: ActivityRowProps) {
  const rowLayout = cn("flex min-w-0 items-center rounded-lg", compact ? "h-8.5 gap-2.5 px-2" : "min-h-13 gap-3 px-3 py-2 hover:bg-muted/40");
  const titleClass = "block truncate text-sm font-normal leading-4.5";
  const detailClass = "mt-0.5 block truncate text-xs leading-4 text-muted-foreground/70";

  const entry = item.type === "member" ? item.entry : null;
  const kind = entry?.resource.kind ?? "baseline";
  const change = entry?.change ?? "baseline";
  const removed = change === "unavailable";
  const surface = compact ? "panel" : "page";
  const unavailable = item.type === "member" && item.unavailable;
  const hasDestination = !unavailable && entry && entry.resource.href.startsWith("/") && !entry.resource.href.startsWith("//");
  const linkedRow = compact && (!entry || hasDestination);
  const label = item.type === "baseline" ? baselineLabel(item.baseline) : activityLabel(item.entry, compact);
  const content = (
    <>
      {entry ? <ResourceMark entry={entry} compact={compact} /> : (
        <span aria-hidden="true" className={cn("flex shrink-0 items-center justify-center text-muted-foreground", compact ? "size-3.5" : "size-6")}>
          <PublicPart path="activity.row.mark" value={{ kind: "baseline", change: "baseline", Icon: LayoutGrid }}>
            {({ Icon }) => <Icon className="size-3.5" strokeWidth={1.5} />}
          </PublicPart>
        </span>
      )}
      <span className="min-w-0 flex-1 text-start" title={label}>
        <PublicPart path="activity.row.summary" value={{ kind }}>
          <span className={titleClass}>{label}</span>
        </PublicPart>
        {!compact ? (
          <PublicPart path="activity.row.detail" value={{ kind }}>
            <span className={detailClass}>{item.type === "baseline" ? baselineDetail(item.baseline) : activityDetail(item.entry)}</span>
          </PublicPart>
        ) : null}
      </span>
      <ObservedTime timestamp={item.timestamp} now={now} compact={compact} />
      {compact ? <UnreadDot unread={item.unread} /> : null}
    </>
  );

  let action: ReactNode = null;
  if (!entry) {
    action = (
      <PublicPart path="activity.row.openLibrary" value={{ label: t("activity.open_library"), surface }}>
        {({ label: openLabel }) => compact ? (
          <Link to="/extensions" onClick={onResourceOpen} className={cn(buttonVariants({ variant: "ghost" }), rowLayout, "w-full justify-start")} aria-label={openLabel} aria-description={label}>
            {content}
          </Link>
        ) : (
          <Link to="/extensions" className={cn(buttonVariants({ variant: "ghost", size: "xs" }), ACTION_LAYOUT)}>{openLabel}</Link>
        )}
      </PublicPart>
    );
  } else if (compact && hasDestination) {
    action = (
      <PublicPart path="activity.row.panelLink" value={{ kind: entry.resource.kind }}>
        <Link to={entry.resource.href} onClick={onResourceOpen} className={cn(buttonVariants({ variant: "ghost" }), rowLayout, "w-full justify-start")} aria-label={t("activity.open_resource", { label: entry.resource.label })} aria-description={label}>
          {content}
        </Link>
      </PublicPart>
    );
  } else if (!compact) {
    if (removed) {
      action = (
        <PublicPart path="activity.row.askAdmin" value={{ label: t("activity.ask_admin"), title: t("activity.ask_admin_hint") }}>
          {({ label, title }) => (
            <Tooltip>
              <TooltipTrigger render={<span tabIndex={0} />} className="min-w-18 shrink-0 rounded-sm text-right text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring" data-activity-ask-admin>
                {label}
              </TooltipTrigger>
              <TooltipContent>{title}</TooltipContent>
            </Tooltip>
          )}
        </PublicPart>
      );
    } else if (hasDestination && onTrySkill && canTrySkill(entry)) {
      action = (
        <PublicPart path="activity.row.trySkill" value={{ label: t("activity.try_it") }}>
          {({ label }) => (
            <Button variant="ghost" size="xs" className={ACTION_LAYOUT} aria-label={t("activity.try_resource", { label: entry.resource.label })} onClick={() => onTrySkill(entry.resource)}>
              {label}
            </Button>
          )}
        </PublicPart>
      );
    } else if (hasDestination) {
      action = (
        <PublicPart path="activity.row.openResource" value={{ label: t(RESOURCE_ACTION[entry.resource.kind]), kind: entry.resource.kind }}>
          {({ label }) => (
            <Link to={entry.resource.href} className={cn(buttonVariants({ variant: "ghost", size: "xs" }), ACTION_LAYOUT)} aria-label={t("activity.open_resource", { label: entry.resource.label })}>
              {label}
            </Link>
          )}
        </PublicPart>
      );
    } else {
      action = <span className="w-18 shrink-0" />;
    }
  }
  return (
    <div role="listitem" data-activity-row={entry?.id ?? "baseline"} data-activity-kind={kind} data-unavailable={removed || undefined} className={linkedRow ? undefined : cn(rowLayout, removed && "text-muted-foreground/70")}>
      <PublicPart path="activity.row" value={{ kind, change, surface, unread: item.unread, unavailable }}>
        {linkedRow ? null : content}
        {action}
      </PublicPart>
    </div>
  );
}
