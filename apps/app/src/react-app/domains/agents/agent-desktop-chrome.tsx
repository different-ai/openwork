import type { RemoteBrowserChrome, RemoteDesktopScreenChrome, RemoteDesktopView } from "@openwork/remote-desktop";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  Plus,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import { useRef, useState, type ReactElement, type ReactNode } from "react";

import { PanelTab, PanelTabClose, PanelTabItem, PanelTabList } from "@/components/panel-tabs";
import { Button, buttonVariants } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

export function agentDesktopStatus(state: RemoteDesktopScreenChrome["state"], agentName: string): string | null {
  if (state === "control") return t("agents.desktop_you_have_control", { name: agentName });
  if (state === "waiting") return t("agents.desktop_waiting");
  if (state === "stopped") return t("agents.desktop_stopped");
  return null;
}

function Hint({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

function IconButton({
  label,
  onClick,
  disabled,
  pressed,
  children,
  ...rest
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  children: ReactNode;
  [data: `data-${string}`]: string | undefined;
}) {
  return (
    <Hint label={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled}
        onClick={onClick}
        className={cn("shrink-0", pressed === true && "bg-muted text-foreground", pressed === false && "text-muted-foreground")}
        {...rest}
      >
        {children}
      </Button>
    </Hint>
  );
}

function BrowserTabStrip({ browser }: { browser: RemoteBrowserChrome }) {
  return (
    <PanelTabList values={browser.tabs.map((tab) => tab.id)} onReorder={() => {}} aria-label={t("agents.desktop_tabs")}>
      {browser.tabs.map((tab) => (
        <PanelTabItem key={tab.id} value={tab.id}>
          <div className="relative" data-agent-desktop-tab={tab.id}>
            <PanelTab
              active={tab.active}
              title={tab.url ? `${tab.label}\n${tab.url}` : tab.label}
              aria-label={t("agents.desktop_select_tab", { label: tab.label })}
              aria-current={tab.active ? "page" : undefined}
              onClick={() => browser.activateTab(tab.id)}
            >
              {tab.loading ? <Loader2 className="animate-spin" /> : <Globe />}
              <span className="min-w-0 flex-1 truncate text-left">{tab.label}</span>
            </PanelTab>
            {browser.canCloseTabs ? <PanelTabClose active={tab.active} label={tab.label} onClose={() => browser.closeTab(tab.id)} /> : null}
          </div>
        </PanelTabItem>
      ))}
    </PanelTabList>
  );
}

function AddressBar({ browser }: { browser: RemoteBrowserChrome }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <InputGroup className="mx-1 h-7 flex-1 rounded-md">
      <InputGroupInput
        ref={input}
        type="text"
        className="h-7"
        aria-label={t("agents.desktop_address")}
        placeholder={t("agents.desktop_address_placeholder")}
        value={draft ?? browser.address}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => {
          const field = event.currentTarget;
          setDraft(browser.address ? browser.url : "");
          requestAnimationFrame(() => field.select());
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (browser.navigate(draft ?? "")) input.current?.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            input.current?.blur();
          }
        }}
      />
      <InputGroupAddon align="inline-start" className="ps-2">
        {browser.secure ? <Lock /> : <Globe />}
      </InputGroupAddon>
    </InputGroup>
  );
}

export function AgentDesktopChrome({
  chrome,
  agentName,
  running,
  expanded,
  onExpand,
  onClose,
}: {
  chrome: RemoteDesktopScreenChrome;
  agentName: string;
  running: boolean;
  expanded: boolean;
  onExpand?: () => void;
  onClose: () => void;
}) {
  const browser = chrome.view === "browser" ? chrome.browser : null;
  const status = agentDesktopStatus(chrome.state, agentName);
  const viewLabel = (view: RemoteDesktopView) => (view === "browser" ? t("agents.desktop_browser") : t("agents.desktop_computer"));
  const external = browser && /^https?:\/\//.test(browser.url) ? browser.url : null;
  return (
    <TooltipProvider delay={1000}>
      <div data-agent-desktop-chrome="" className="shrink-0 border-b border-border bg-background mac:bg-background/80 mac:backdrop-blur-2xl mac:backdrop-saturate-150">
        <div className={cn("flex h-10 items-center gap-1 px-2", browser && "border-b border-border/60")}>
          <div className="no-scrollbar min-w-0 flex-1 overflow-x-auto">
            {browser ? <BrowserTabStrip browser={browser} /> : (
              <span className="flex h-8 w-fit max-w-full items-center gap-2 rounded-xl bg-muted/80 px-2 text-sm text-foreground">
                {chrome.view === "browser" ? <Globe className="size-4 shrink-0" aria-hidden /> : <Monitor className="size-4 shrink-0" aria-hidden />}
                <span className="truncate">
                  {chrome.view === "browser" ? t("agents.desktop_browser_of", { name: agentName }) : t("agents.desktop_computer_of", { name: agentName })}
                </span>
              </span>
            )}
          </div>
          {browser ? (
            <IconButton label={t("agents.desktop_new_tab")} onClick={browser.newTab} disabled={!chrome.connected}>
              <Plus />
            </IconButton>
          ) : null}
          {chrome.stopping || (running && chrome.stop) ? (
            <IconButton
              label={chrome.stopping ? t("agents.desktop_stopping") : t("agents.desktop_stop")}
              onClick={() => chrome.stop?.()}
              disabled={chrome.stopping}
              data-agent-desktop-stop=""
            >
              {chrome.stopping ? <Loader2 className="animate-spin" /> : <Square />}
            </IconButton>
          ) : null}
          {chrome.views.length > 1 ? (
            <div role="group" aria-label={t("agents.desktop_views")} className="flex shrink-0 items-center">
              {chrome.views.map((view) => (
                <IconButton
                  key={view}
                  label={viewLabel(view)}
                  pressed={chrome.view === view}
                  disabled={chrome.viewSwitchDisabled}
                  onClick={() => chrome.setView(view)}
                  data-agent-desktop-view={view}
                >
                  {view === "browser" ? <Globe /> : <Monitor />}
                </IconButton>
              ))}
            </div>
          ) : null}
          {onExpand ? (
            <IconButton label={expanded ? t("agents.desktop_collapse") : t("agents.desktop_expand")} onClick={onExpand}>
              {expanded ? <Minimize2 /> : <Maximize2 />}
            </IconButton>
          ) : null}
          <IconButton label={t("agents.desktop_close")} onClick={onClose}>
            <X />
          </IconButton>
        </div>
        {browser ? (
          <div data-agent-desktop-toolbar="" className="flex h-10 items-center gap-1 px-2">
            <IconButton label={t("agents.desktop_back")} onClick={() => browser.history("back")} disabled={!browser.canGoBack}>
              <ArrowLeft />
            </IconButton>
            <IconButton label={t("agents.desktop_forward")} onClick={() => browser.history("forward")} disabled={!browser.canGoForward}>
              <ArrowRight />
            </IconButton>
            <IconButton label={t("agents.desktop_reload")} onClick={() => browser.history("reload")} disabled={!chrome.connected}>
              {browser.loading ? <Loader2 className="animate-spin" /> : <RotateCw />}
            </IconButton>
            <AddressBar browser={browser} />
            {external ? (
              <Hint label={t("agents.desktop_open_page")}>
                <a
                  href={external}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t("agents.desktop_open_page")}
                  className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "shrink-0")}
                >
                  <ExternalLink />
                </a>
              </Hint>
            ) : null}
          </div>
        ) : null}
      </div>
      {status ? (
        <p role="status" data-agent-desktop-status={chrome.state} className="shrink-0 border-b border-border/60 px-3 py-1.5 text-xs text-muted-foreground">
          {status}
        </p>
      ) : null}
    </TooltipProvider>
  );
}
