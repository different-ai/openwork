import { createContext, use, useCallback, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { AppWindow, LockKeyhole, PanelRight } from "lucide-react";
import { markFeatureUsed } from "@/app/lib/den";
import type { ArtifactHostWindow } from "@/components/chat/mcp-app-frame";
import { Button } from "@/components/ui/button";
import { PortalContainerContext } from "@/components/ui/portal-container";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { canFloat, openFloatingWindow } from "@/react-app/infra/floating-window";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { useOrgFeatureState } from "../domains/cloud/use-org-feature";
import { useAppsIdentity } from "../domains/apps/use-apps";
import { useWorkspaceMaybe } from "./workspace-provider";
import { artifactWindowStore, type ArtifactEntry } from "./artifact-window-store";

let nextArtifactWindow = 0;

function prepareArtifactWindow(doc: Document): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = doc.createElement("script");
    const base = new URL(import.meta.env.BASE_URL || "./", window.location.href);
    script.src = new URL("artifact-window-runtime.js", base).href;
    const timeout = window.setTimeout(() => finish(false), 3000);
    const finish = (ready: boolean) => {
      window.clearTimeout(timeout);
      script.onload = script.onerror = null;
      script.remove();
      if (ready) resolve();
      else reject(new Error("The artifact window could not start."));
    };
    script.onload = () => {
      const host: ArtifactHostWindow | null = doc.defaultView;
      finish(Boolean(host?.__openworkArtifactPostMessage));
    };
    script.onerror = () => finish(false);
    doc.head.appendChild(script);
  });
}

type Registry = ReturnType<typeof artifactWindowStore>;
type Host = { registry: Registry; workspaceId: string; server: string; enabled: boolean; resolved: boolean };
const Windows = createContext<Host | null>(null);

const WindowActionsSlot = createContext<HTMLElement | null>(null);
export const useWindowActions = () => use(WindowActionsSlot);

export function WindowActions({ children }: { children: ReactNode }) {
  const slot = useWindowActions();
  return slot ? createPortal(children, slot) : null;
}

function WindowFrame({ title, onReturn, children }: { title: string; onReturn: () => void; children: ReactNode }) {
  const [actions, setActions] = useState<HTMLElement | null>(null);
  return <section data-testid="artifact-window" aria-label={title} className="flex h-dvh w-dvw flex-col overflow-hidden bg-background text-foreground">
    <header className="window-titlebar flex shrink-0 items-center gap-1 border-b border-border px-3 electron:titlebar-drag mac:mac-window-controls-inset">
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
      <div ref={setActions} className="flex shrink-0 items-center gap-1 titlebar-no-drag" />
      <PublicPart path="artifacts.window.return" value={{ Icon: PanelRight, label: "Return to OpenWork" }}>
        {({ Icon, label }) => <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon-sm" className="shrink-0 titlebar-no-drag" aria-label={label} onClick={onReturn}>
            <Icon className="size-4" />
          </Button>} />
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>}
      </PublicPart>
    </header>
    <WindowActionsSlot.Provider value={actions}>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">{children}</div>
    </WindowActionsSlot.Provider>
  </section>;
}

function OpenWindows({ registry }: { registry: Registry }) {
  const entries = useSyncExternalStore(registry.subscribe, registry.read);
  const lifecycle = useCallback((node: HTMLElement | null) => node ? registry.dispose : undefined, [registry]);
  return <>
    <span hidden ref={lifecycle} />
    {entries.map(entry => {
      const { slot, title } = entry;
      if (!slot) return null;
      const close = () => registry.close(entry);
      const returnToOpenWork = () => {
        window.focus();
        entry.returnToSource();
        close();
        entry.focusTrigger();
      };
      return createPortal(
        <PortalContainerContext.Provider value={slot}>
          <PublicPart path="artifacts.window.frame" value={{}}>
            <WindowFrame title={title} onReturn={returnToOpenWork}>{entry.content(close)}</WindowFrame>
          </PublicPart>
        </PortalContainerContext.Provider>, slot, entry.key);
    })}
  </>;
}

export function ArtifactWindowHost({ children }: { children: ReactNode }) {
  const isMac = canFloat() && window.__OPENWORK_ELECTRON__?.meta?.platform === "darwin";
  const { identityVerified, principalId, scope } = useAppsIdentity();
  const { workspaceId = "", openworkServerClient } = useWorkspaceMaybe() ?? {};
  const server = openworkServerClient?.baseUrl ?? "";
  const memberScope = JSON.stringify([scope, principalId]);
  const eligible = isMac && identityVerified && Boolean(workspaceId && server);
  const feature = useOrgFeatureState("artifactWindows", { active: eligible, memberScope });
  const enabled = eligible && feature.resolved && feature.enabled;
  const registry = useMemo(artifactWindowStore, [memberScope, workspaceId, server, enabled]);
  const host = useMemo(() => eligible ? { registry, workspaceId, server, enabled, resolved: feature.resolved } : null,
    [registry, workspaceId, server, enabled, eligible, feature.resolved]);
  return <Windows.Provider value={host}>{children}{enabled && <OpenWindows registry={registry} />}</Windows.Provider>;
}

export function ArtifactWindow({ title, artifactKey, active = true, controlContainer, children, detached, onReturn }: {
  title: string;
  artifactKey: string;
  active?: boolean;
  controlContainer?: HTMLElement | null;
  children: (popOutControl: ReactNode, floating: boolean) => ReactNode;
  detached?: ArtifactEntry["content"];
  onReturn?: () => void;
}) {
  const host = use(Windows);
  const workspace = useWorkspaceMaybe();
  const eligible = host && host.workspaceId === workspace?.workspaceId && host.server === workspace.openworkServerClient?.baseUrl;
  if (!eligible) return children(null, false);
  return <WindowSource host={host} title={title} artifactKey={artifactKey} active={active} controlContainer={controlContainer}
    detached={detached} onReturn={onReturn}>{children}</WindowSource>;
}

function WindowSource({ host, title, artifactKey, active, controlContainer, children, detached, onReturn }:
  Parameters<typeof ArtifactWindow>[0] & { host: Host }) {
  const { registry, enabled, resolved } = host;
  const entries = useSyncExternalStore(registry.subscribe, registry.read);
  const entry = entries.find(item => item.key === artifactKey);
  const slot = entry?.slot;
  const opening = Boolean(entry && !slot);
  const [failed, setFailed] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const open = () => {
    if (!active || !enabled || entry) return;
    setFailed(null);
    registry.open({
      key: artifactKey, title, content: detached ?? (() => children(null, true)),
      focusTrigger: () => window.requestAnimationFrame(() => trigger.current?.focus()),
      returnToSource: () => { onReturn?.(); void navigate({ pathname: location.pathname, search: location.search, hash: location.hash }); },
      failed: () => setFailed(artifactKey),
    }, (ready, closed) => openFloatingWindow({
      name: `artifact-${++nextArtifactWindow}`, placementKey: "artifact", title,
      width: 900, height: 700, prepare: prepareArtifactWindow,
      onReady: container => {
        ready(container);
        container.ownerDocument.defaultView?.focus();
        markFeatureUsed("artifactWindows");
      },
      onClosed: closed,
    }));
  };
  const control = !slot && active && resolved ? (
    <PublicPart path="artifacts.window.open" value={{ Icon: enabled ? AppWindow : LockKeyhole, label: "Open in new window", disabled: !enabled || opening }}>
      {({ Icon, label, disabled }) => <Tooltip>
        <TooltipTrigger render={<Button ref={trigger} variant="ghost" size="icon-sm" aria-label={label} aria-disabled={disabled} onClick={open}>
          <Icon className="size-4" />
        </Button>} />
        <TooltipContent>{enabled ? label : "Artifact windows are off. Ask your OpenWork administrator about access."}</TooltipContent>
      </Tooltip>}
    </PublicPart>
  ) : null;
  if (slot) return <div className="flex h-full min-h-28 flex-col items-center justify-center gap-2 p-4 text-center">
    <p role="status" className="text-sm text-muted-foreground">{title} is open in its own window.</p>
    <PublicPart path="artifacts.window.focus" value={{ label: "Focus window" }}>
      {({ label }) => <Button variant="outline" size="sm" onClick={() => slot.ownerDocument.defaultView?.focus()}>{label}</Button>}
    </PublicPart>
  </div>;
  return <>
    {controlContainer && control ? createPortal(control, controlContainer) : null}
    {failed === artifactKey ? <p role="status" className="shrink-0 px-3 py-2 text-xs text-muted-foreground">Couldn’t open a window. Try again or use this preview.</p> : null}
    {children(controlContainer ? null : control, false)}
  </>;
}
