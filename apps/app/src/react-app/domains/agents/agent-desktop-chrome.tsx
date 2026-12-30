import type { RemoteBrowserChrome, RemoteDesktopScreenChrome, RemoteDesktopView } from "@openwork/remote-desktop";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Loader2,
  Monitor,
  Plus,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import { useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { PanelTab, PanelTabClose, PanelTabItem, PanelTabList } from "@/components/panel-tabs";
import { Button, buttonVariants } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { SidePaneTabs, SidePaneToolbar } from "@/react-app/design-system/side-pane-frame";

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
  children,
  ...rest
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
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
        disabled={disabled}
        onClick={onClick}
        className="shrink-0"
        {...rest}
      >
        {children}
      </Button>
    </Hint>
  );
}

function ViewTab({ view, active, label, disabled, onSelect }: { view: RemoteDesktopView; active: boolean; label: string; disabled: boolean; onSelect: () => void }) {
  return (
    <PanelTabItem value={`view:${view}`}>
      <PublicPart path="agents.desktop.view" value={{ label, Icon: view === "browser" ? Globe : Monitor, view, disabled, selected: active }}>
        {({ label, Icon }) => (
          <PanelTab active={active} disabled={disabled} aria-current={active ? "page" : undefined} data-agent-desktop-view={view} onClick={onSelect}>
            <Icon />
            <span className="min-w-0 flex-1 truncate text-left">{label}</span>
          </PanelTab>
        )}
      </PublicPart>
    </PanelTabItem>
  );
}

function DesktopTabs({ chrome, browser }: { chrome: RemoteDesktopScreenChrome; browser: RemoteBrowserChrome | null }) {
  const viewLabel = (view: RemoteDesktopView) => (view === "browser" ? t("agents.desktop_browser") : t("agents.desktop_computer"));
  const pages = browser?.tabs ?? [];
  const views = chrome.views.filter((view) => !(view === "browser" && pages.length > 0));
  return (
    <PanelTabList values={[...pages.map((tab) => tab.id), ...views.map((view) => `view:${view}`)]} onReorder={() => {}} aria-label={t("agents.desktop_tabs")}>
      {pages.map((tab) => (
        <PanelTabItem key={tab.id} value={tab.id}>
          <div className="relative" data-agent-desktop-tab={tab.id}>
            <PublicPart path="agents.desktop.tab" value={{ selected: tab.active, loading: tab.loading, Icon: Globe }}>
              {({ Icon }) => (
                <PanelTab
                  active={tab.active}
                  title={tab.url ? `${tab.label}\n${tab.url}` : tab.label}
                  aria-label={t("agents.desktop_select_tab", { label: tab.label })}
                  aria-current={tab.active ? "page" : undefined}
                  onClick={() => browser?.activateTab(tab.id)}
                >
                  {tab.loading ? <Loader2 className="animate-spin" /> : <Icon />}
                  <span className="min-w-0 flex-1 truncate text-left">{tab.label}</span>
                </PanelTab>
              )}
            </PublicPart>
            {browser?.canCloseTabs ? <PanelTabClose active={tab.active} label={tab.label} onClose={() => browser.closeTab(tab.id)} /> : null}
          </div>
        </PanelTabItem>
      ))}
      {views.map((view) => (
        <ViewTab key={view} view={view} active={chrome.view === view} label={viewLabel(view)} disabled={chrome.viewSwitchDisabled && chrome.view !== view} onSelect={() => chrome.setView(view)} />
      ))}
    </PanelTabList>
  );
}

function AddressBar({ browser }: { browser: RemoteBrowserChrome }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <PublicPart path="agents.desktop.address" value={{ label: t("agents.desktop_address"), placeholder: t("agents.desktop_address_placeholder"), Icon: Globe, disabled: false }}>
      {({ label, placeholder, Icon }) => (
        <InputGroup className="mx-1 h-7 flex-1 rounded-md">
          <InputGroupInput
            ref={input}
            type="text"
            className="h-7"
            aria-label={label}
            placeholder={placeholder}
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
            <Icon />
          </InputGroupAddon>
        </InputGroup>
      )}
    </PublicPart>
  );
}

export function AgentDesktopChrome({
  chrome,
  agentName,
  running,
  tabsHost,
  titlebar,
  onClose,
}: {
  chrome: RemoteDesktopScreenChrome;
  agentName: string;
  running: boolean;
  tabsHost: HTMLElement | null;
  titlebar: boolean;
  onClose: () => void;
}) {
  const browser = chrome.view === "browser" ? chrome.browser : null;
  const statusState = chrome.state === "control" || chrome.state === "waiting" || chrome.state === "stopped" ? chrome.state : null;
  const external = browser && /^https?:\/\//.test(browser.url) ? browser.url : null;
  const closeButton = (
    <PublicPart path="agents.desktop.close" value={{ label: t("agents.desktop_close"), Icon: X, invoke: onClose }}>
      {({ label, Icon, invoke }) => <IconButton label={label} onClick={invoke}><Icon /></IconButton>}
    </PublicPart>
  );
  const tabs = (
    <>
      <SidePaneTabs titlebar={titlebar}>
        <DesktopTabs chrome={chrome} browser={browser} />
      </SidePaneTabs>
      {browser ? (
        <PublicPart path="agents.desktop.newTab" value={{ label: t("agents.desktop_new_tab"), Icon: Plus, disabled: !chrome.connected }}>
          {({ label, Icon, disabled }) => (
            <IconButton label={label} onClick={browser.newTab} disabled={disabled}>
              <Icon />
            </IconButton>
          )}
        </PublicPart>
      ) : null}
      {chrome.stopping || (running && chrome.stop) ? (
        <PublicPart path="agents.desktop.stop" value={{ disabled: chrome.stopping }}>
          <IconButton
            label={chrome.stopping ? t("agents.desktop_stopping") : t("agents.desktop_stop")}
            onClick={() => chrome.stop?.()}
            disabled={chrome.stopping}
            data-agent-desktop-stop=""
          >
            {chrome.stopping ? <Loader2 className="animate-spin" /> : <Square />}
          </IconButton>
        </PublicPart>
      ) : null}
      {titlebar ? null : closeButton}
    </>
  );
  return (
    <TooltipProvider delay={1000}>
      {tabsHost ? createPortal(tabs, tabsHost) : (
        <div data-agent-desktop-tabs="" className="flex h-10 shrink-0 items-center gap-1 border-b border-border/60 px-2">{tabs}</div>
      )}
      {chrome.view === "browser" ? (
        <SidePaneToolbar data-agent-desktop-toolbar="">
          <PublicPart path="agents.desktop.back" value={{ label: t("agents.desktop_back"), Icon: ArrowLeft, disabled: !browser?.canGoBack }}>
            {({ label, Icon, disabled }) => (
              <IconButton label={label} onClick={() => browser?.history("back")} disabled={disabled}>
                <Icon />
              </IconButton>
            )}
          </PublicPart>
          <PublicPart path="agents.desktop.forward" value={{ label: t("agents.desktop_forward"), Icon: ArrowRight, disabled: !browser?.canGoForward }}>
            {({ label, Icon, disabled }) => (
              <IconButton label={label} onClick={() => browser?.history("forward")} disabled={disabled}>
                <Icon />
              </IconButton>
            )}
          </PublicPart>
          <PublicPart path="agents.desktop.reload" value={{ label: t("agents.desktop_reload"), Icon: RotateCw, disabled: !browser || !chrome.connected, loading: Boolean(browser?.loading) }}>
            {({ label, Icon, disabled }) => (
              <IconButton label={label} onClick={() => browser?.history("reload")} disabled={disabled}>
                {browser?.loading ? <Loader2 className="animate-spin" /> : <Icon />}
              </IconButton>
            )}
          </PublicPart>
          {browser ? <AddressBar browser={browser} /> : (
            <PublicPart path="agents.desktop.address" value={{ label: t("agents.desktop_address"), placeholder: t("agents.desktop_address_placeholder"), Icon: Globe, disabled: true }}>
              {({ label, placeholder, Icon }) => (
                <InputGroup className="mx-1 h-7 flex-1 rounded-md">
                  <InputGroupInput type="text" className="h-7" aria-label={label} placeholder={placeholder} value="" disabled readOnly />
                  <InputGroupAddon align="inline-start" className="ps-2">
                    <Icon />
                  </InputGroupAddon>
                </InputGroup>
              )}
            </PublicPart>
          )}
          {external ? (
            <PublicPart path="agents.desktop.openPage" value={{ label: t("agents.desktop_open_page"), Icon: ExternalLink }}>
              {({ label, Icon }) => (
                <Hint label={label}>
                  <a
                    href={external}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={label}
                    className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "shrink-0")}
                  >
                    <Icon />
                  </a>
                </Hint>
              )}
            </PublicPart>
          ) : null}
          {titlebar ? closeButton : null}
        </SidePaneToolbar>
      ) : null}
      {statusState && (
        <PublicPart path="agents.desktop.status" value={{ state: statusState }}>
          <p role="status" data-agent-desktop-status={statusState} className="shrink-0 border-b border-border/60 px-3 py-1.5 text-xs text-muted-foreground">
            {agentDesktopStatus(statusState, agentName)}
          </p>
        </PublicPart>
      )}
    </TooltipProvider>
  );
}
