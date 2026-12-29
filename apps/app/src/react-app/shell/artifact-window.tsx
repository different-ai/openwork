import { useCallback, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AppWindow, LockKeyhole, PanelRight } from "lucide-react";
import { markFeatureUsed } from "@/app/lib/den";
import type { ArtifactHostWindow } from "@/components/chat/mcp-app-frame";
import { Button } from "@/components/ui/button";
import { PortalContainerContext } from "@/components/ui/portal-container";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { canFloat, openFloatingWindow } from "@/react-app/infra/floating-window";
import { useOrgFeatureState } from "../domains/cloud/use-org-feature";
import { useAppsIdentity } from "../domains/apps/use-apps";
import { useWorkspaceMaybe } from "./workspace-provider";
import { t } from "@/i18n";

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
      else reject(new Error(t("shell.the_artifact_window_could_not_start")));
    };
    script.onload = () => {
      const host: ArtifactHostWindow | null = doc.defaultView;
      finish(Boolean(host?.__openworkArtifactPostMessage));
    };
    script.onerror = () => finish(false);
    doc.head.appendChild(script);
  });
}

export function ArtifactWindow({ title, artifactKey, active = true, controlContainer, children }: {
  title: string;
  artifactKey: string;
  active?: boolean;
  controlContainer?: HTMLElement | null;
  children: (popOutControl: ReactNode, floating: boolean) => ReactNode;
}) {
  const isMac = canFloat() && window.__OPENWORK_ELECTRON__?.meta?.platform === "darwin";
  const { identityVerified, principalId, scope } = useAppsIdentity();
  const { workspaceId, openworkServerClient } = useWorkspaceMaybe() ?? {};
  const eligible = active && isMac && identityVerified && Boolean(workspaceId && openworkServerClient);
  const memberScope = JSON.stringify([scope, principalId]);
  const feature = useOrgFeatureState("artifactWindows", { active: eligible, memberScope });
  const enabled = eligible && feature.resolved && feature.enabled;
  const scopeKey = JSON.stringify([memberScope, workspaceId, openworkServerClient?.baseUrl, artifactKey]);
  const [shown, setShown] = useState<{ slot: HTMLElement; scopeKey: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  const dispose = useRef<(() => void) | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const lifecycle = useCallback((node: HTMLElement | null) => {
    if (!node || !enabled) return;
    return () => {
      dispose.current?.();
      dispose.current = null;
      setShown(current => current?.scopeKey === scopeKey ? null : current);
      setOpening(false);
      setFailed(false);
    };
  }, [enabled, scopeKey]);
  const slot = enabled && shown?.scopeKey === scopeKey ? shown.slot : null;

  const focusTrigger = () => window.requestAnimationFrame(() => trigger.current?.focus());
  const returnToOpenWork = () => {
    window.focus();
    dispose.current?.();
    dispose.current = null;
    setShown(null);
    focusTrigger();
  };
  const open = () => {
    if (!enabled || dispose.current) return;
    setFailed(false);
    let ready = false;
    dispose.current = openFloatingWindow({
      name: `artifact-${++nextArtifactWindow}`, placementKey: "artifact", title,
      width: 900, height: 700, prepare: prepareArtifactWindow,
      onReady: (container) => {
        ready = true;
        setOpening(false);
        setShown({ slot: container, scopeKey });
        container.ownerDocument.defaultView?.focus();
        markFeatureUsed("artifactWindows");
      },
      onClosed: () => {
        dispose.current = null;
        setOpening(false);
        setShown(null);
        setFailed(!ready);
        focusTrigger();
      },
    });
    if (dispose.current) setOpening(true);
    else setFailed(true);
  };

  const control = !slot && eligible && feature.resolved ? (
    <Tooltip>
      <TooltipTrigger render={<Button ref={trigger} variant="ghost" size="icon-sm" aria-label={t("shell.open_in_new_window")} aria-disabled={!enabled || opening} onClick={open}>
        {enabled ? <AppWindow className="size-4" /> : <LockKeyhole className="size-4 text-muted-foreground" />}
      </Button>} />
      <TooltipContent>{enabled ? t("shell.open_in_new_window") : t("shell.artifact_windows_are_off_ask_your_openwork")}</TooltipContent>
    </Tooltip>
  ) : null;

  return <>
    <span hidden ref={lifecycle} />
    {slot ? <>
      <div className="flex h-full min-h-28 flex-col items-center justify-center gap-2 p-4 text-center">
        <p role="status" className="text-sm text-muted-foreground">{t("shell.is_open_in_its_own_window", { title })}</p>
        <Button variant="outline" size="sm" onClick={() => slot.ownerDocument.defaultView?.focus()}>{t("shell.focus_window")}</Button>
      </div>
      {createPortal(
        <PortalContainerContext.Provider value={slot}>
          <section data-testid="artifact-window" aria-label={title} className="flex h-dvh w-dvw flex-col overflow-hidden bg-background text-foreground">
            <header className="window-titlebar flex shrink-0 items-center justify-between gap-3 border-b border-border px-3 electron:titlebar-drag mac:mac-window-controls-inset">
              <span className="truncate text-sm font-medium">{title}</span>
              <Button variant="ghost" size="sm" className="shrink-0 titlebar-no-drag" onClick={returnToOpenWork}>
                <PanelRight className="size-4" />{t("shell.return_to_openwork")}
              </Button>
            </header>
            <div className="flex min-h-0 flex-1 flex-col overflow-auto">{children(null, true)}</div>
          </section>
        </PortalContainerContext.Provider>, slot)}
    </> : <>
      {controlContainer && control ? createPortal(control, controlContainer) : null}
      {failed ? <p role="status" className="shrink-0 px-3 py-2 text-xs text-muted-foreground">{t("shell.couldnt_open_a_window_try_again_or")}</p> : null}
      {children(controlContainer ? null : control, false)}
    </>}
  </>;
}
