import { PanelRight } from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";

export function SidePaneTitlebar({ titlebar, children, onClose }: {
  titlebar: boolean;
  children: ReactNode;
  onClose?: () => void;
}) {
  return (
    <div
      data-panel-titlebar-row={titlebar ? "" : undefined}
      className={cn("shrink-0", titlebar ? null : "border-b border-border bg-background mac:bg-background/80 mac:backdrop-blur-2xl mac:backdrop-saturate-150")}
    >
      <div
        data-panel-titlebar={titlebar ? "" : undefined}
        className={cn(
          "flex items-center gap-1",
          titlebar
            ? "window-titlebar pe-2 electron:titlebar-drag [&_[data-panel-tab-active=true]]:bg-dls-surface [&_[data-panel-tab-active=true]]:shadow-sm"
            : "h-10 border-b border-border/60 px-2",
        )}
      >
        {titlebar ? <span data-panel-titlebar-separator aria-hidden="true" className="me-1 h-4 w-px shrink-0 bg-foreground/20" /> : null}
        {children}
        {titlebar && onClose ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="ms-auto rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground titlebar-no-drag"
            onClick={onClose}
            aria-label={t("common.close_side_panel")}
            title={t("common.close_side_panel")}
          >
            <PanelRight />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function SidePaneTabs({ titlebar, className, ...props }: ComponentProps<"div"> & { titlebar: boolean }) {
  return <div className={cn("no-scrollbar min-w-0 overflow-x-auto", titlebar ? "titlebar-no-drag" : "flex-1", className)} {...props} />;
}

export function SidePaneCard({ titlebar, children, ref }: { titlebar: boolean; children?: ReactNode; ref?: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
      data-panel-card={titlebar ? "" : undefined}
      className={titlebar
        ? "flex min-h-0 flex-1 flex-col overflow-hidden rounded-r-[14px] border border-border bg-dls-surface [&_[data-browser-toolbar]]:!bg-transparent [&_[data-browser-toolbar]]:[backdrop-filter:none]! [&_[data-browser-page]]:mx-1.5 [&_[data-browser-page]]:mb-1.5"
        : "contents"}
    >
      {children}
    </div>
  );
}

export function SidePaneToolbar({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-browser-toolbar
      className={cn("flex h-10 shrink-0 items-center gap-1 border-b border-border bg-background px-2 mac:bg-background/80 mac:backdrop-blur-2xl mac:backdrop-saturate-150", className)}
      {...props}
    />
  );
}

export function SidePanePage({ className, ...props }: ComponentProps<"div">) {
  return <div data-browser-page className={cn("relative min-h-0 flex-1 overflow-hidden", className)} {...props} />;
}
