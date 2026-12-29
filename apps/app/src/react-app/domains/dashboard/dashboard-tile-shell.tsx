/** @jsxImportSource react */
import type { ReactNode } from "react";
import { MoreHorizontal, RefreshCw } from "lucide-react";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

export type DashboardTileActions = (props: { onRefresh?: () => void; refreshing: boolean; badge?: ReactNode }) => ReactNode;

type DashboardTileShellProps = {
  renderActions?: DashboardTileActions;
  actionsPlacement?: "header";
  title: string;
  entryId?: string;
  subtitle?: string;
  badge?: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  compact?: boolean;
  children: ReactNode;
};

export function DashboardTileShell({ title, entryId, subtitle, badge, onRefresh, refreshing = false, compact = false, renderActions, actionsPlacement, children }: DashboardTileShellProps) {
  return (
    <section
      className={compact && actionsPlacement !== "header"
        ? "group/tile relative min-w-0"
        : "relative flex min-h-64 flex-col overflow-hidden rounded-xl border border-border bg-background"}
      data-dashboard-entry={entryId}
      aria-label={title}
    >
      {!compact || actionsPlacement === "header" ? (
        <header className={cn("flex min-h-10 items-center gap-2 border-b border-border px-3 py-1.5", renderActions && actionsPlacement !== "header" && "pr-12")}>
          <PublicPart path="catalog.tile.heading" value={{ subtitleShown: Boolean(subtitle && actionsPlacement !== "header") }}>
            <div className="flex min-w-0 flex-1 items-baseline gap-2">
              <span className="truncate text-sm font-medium">{title}</span>
              {subtitle && actionsPlacement !== "header" ? <span className="truncate text-xs text-muted-foreground">{subtitle}</span> : null}
            </div>
          </PublicPart>
          {badge}
          {actionsPlacement === "header" && renderActions ? renderActions({ onRefresh, refreshing, badge }) : null}
          {onRefresh && !renderActions ? (
            <PublicPart path="catalog.tile.refresh" value={{ Icon: RefreshCw, title: "Refresh", disabled: refreshing }}>
              {({ Icon, title: tooltip }) => <Button
                variant="ghost"
                size="icon"
                aria-label={`Refresh ${title}`}
                title={tooltip}
                onClick={onRefresh}
                disabled={refreshing}
              >
                <Icon className={`size-4 ${refreshing ? "animate-spin" : ""}`} />
              </Button>}
            </PublicPart>
          ) : null}
        </header>
      ) : null}
      <div className={compact ? "min-w-0" : "flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-3"}>{children}</div>
      {actionsPlacement !== "header" && (renderActions || (compact && onRefresh)) ? (
        <div className={cn("absolute right-1 top-1 z-10", compact && "opacity-100 transition-opacity [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/tile:opacity-100 focus-within:opacity-100")}>
          {renderActions ? renderActions({ onRefresh, refreshing, badge }) : <DropdownMenu>
            <PublicPart path="catalog.options" value={{ Icon: MoreHorizontal, disabled: false }}>
              {({ Icon }) => <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="size-7 bg-background/90" aria-label={`Artifact options for ${title}`} title={`Artifact options for ${title}`} />}>
                <Icon className="size-4" />
              </DropdownMenuTrigger>}
            </PublicPart>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>
                <DropdownMenuLabel>
                  <span className="block">{title}</span>
                  {badge}
                </DropdownMenuLabel>
                <PublicPart path="catalog.options.refresh" value={{ Icon: RefreshCw, label: "Refresh", disabled: refreshing }}>
                  {({ Icon, label }) => <DropdownMenuItem onClick={onRefresh} disabled={refreshing} aria-label={`Refresh ${title}`}>
                    <Icon className={`size-4 ${refreshing ? "animate-spin" : ""}`} /> {label}
                  </DropdownMenuItem>}
                </PublicPart>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
      ) : null}
    </section>
  );
}
