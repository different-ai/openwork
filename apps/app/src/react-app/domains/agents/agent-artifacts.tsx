import {
  ArtifactHostProvider,
  ArtifactView,
  artifactTitle,
  type ArtifactHostAdapter,
  type ArtifactItem,
} from "@openwork/artifacts";
import type { PersonalAgentChatTurn } from "@openwork/types/den/personal-agents";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { markFeatureUsed } from "@/app/lib/den";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

import type { AgentsRuntime } from "./agents-runtime";

function currentTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  return document.documentElement.classList.contains("dark")
    || document.documentElement.getAttribute("data-theme") === "dark"
    ? "dark"
    : "light";
}

function latestArtifactFor(turns: readonly PersonalAgentChatTurn[], selected: ArtifactItem | null): ArtifactItem | null {
  if (!selected) return null;
  let newest = selected;
  for (const turn of turns) {
    for (const output of turn.outputs ?? []) {
      if (output.id === selected.id && (output.updatedAt ?? 0) >= (newest.updatedAt ?? 0)) {
        newest = output;
      }
    }
  }
  return newest;
}

export function AgentArtifactSurface({
  runtime,
  agentId,
  turns,
  enabled,
  children,
}: {
  runtime: AgentsRuntime;
  agentId: string;
  turns: readonly PersonalAgentChatTurn[];
  enabled: boolean;
  children: ReactNode;
}) {
  const isMobile = useIsMobile();
  const [selected, setSelected] = useState<ArtifactItem | null>(null);
  const [expanded, setExpanded] = useState(false);
  const opener = useRef<HTMLElement | null>(null);

  const openFile = useCallback((file: ArtifactItem) => {
    if (!enabled) return;
    if (document.activeElement instanceof HTMLElement && !opener.current) {
      opener.current = document.activeElement;
    }
    markFeatureUsed("agentChatArtifacts");
    setSelected((current) => (current?.id === file.id ? current : file));
  }, [enabled]);

  const close = useCallback(() => {
    setSelected(null);
    setExpanded(false);
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) requestAnimationFrame(() => back.focus({ preventScroll: true }));
  }, []);

  const adapter = useMemo<ArtifactHostAdapter>(
    () => ({
      scopeKey: ["personal-agent", runtime.denBaseUrl, runtime.organizationId, runtime.principal, agentId],
      hostName: "OpenWork",
      theme: currentTheme(),
      fetchFileBytes: async (fileId, options) => {
        const response = await runtime.client.getPersonalAgentThreadFile(runtime.organizationId, agentId, fileId, { signal: options?.signal });
        return new Uint8Array(await response.arrayBuffer());
      },
      fetchFileBlob: async (fileId, options) => {
        const response = await runtime.client.getPersonalAgentThreadFile(runtime.organizationId, agentId, fileId, options);
        return response.blob();
      },
      fetchPreviewManifest: (fileId, options) =>
        runtime.client.getPersonalAgentThreadFilePreview(runtime.organizationId, agentId, fileId, options?.signal),
      fetchPreviewPage: async (fileId, page, options) => {
        const response = await runtime.client.getPersonalAgentThreadFilePreviewPage(runtime.organizationId, agentId, fileId, page, options?.signal);
        return response.blob();
      },
      openApp: (appId, options) =>
        runtime.client.openPersonalAgentThreadApp(runtime.organizationId, agentId, appId, options?.signal),
      callAppTool: async (appId, name, args) => {
        const response = await runtime.client.callPersonalAgentThreadApp(runtime.organizationId, agentId, appId, { name, arguments: args });
        return response.result;
      },
    }),
    [agentId, runtime.client, runtime.denBaseUrl, runtime.organizationId, runtime.principal],
  );

  const active = enabled ? latestArtifactFor(turns, selected) : null;
  const panelOpen = active !== null;
  const label = active ? artifactTitle(active) : "Artifact";

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isMobile || !active || event.key !== "Escape" || event.defaultPrevented) return;
    if (document.querySelector("[role='menu'], [role='dialog']")) return;
    event.preventDefault();
    close();
  };

  return (
    <ArtifactHostProvider adapter={adapter} openFile={openFile} openFileId={active?.id ?? null}>
      <div className="flex h-full min-h-0 min-w-0 flex-1" data-agent-artifact-layout="" onKeyDown={onKeyDown}>
        <div className={cn("flex min-h-0 min-w-0 flex-col", !isMobile && panelOpen ? (expanded ? "hidden" : "w-[clamp(360px,38%,540px)] shrink-0") : "flex-1")}>
          {children}
        </div>
        {!isMobile && active ? (
          <aside
            aria-label={label}
            data-agent-artifact-panel={active.id}
            className="flex min-h-0 min-w-0 flex-1 flex-col border-l border-border bg-[var(--oa-bg)]"
          >
            <ArtifactView
              key={active.id}
              file={active}
              onClose={close}
              expanded={expanded}
              onExpand={() => setExpanded((value) => !value)}
            />
          </aside>
        ) : null}
      </div>
      {isMobile ? (
        <Sheet open={active !== null} onOpenChange={(next) => { if (!next) close(); }}>
          <SheetContent data-agent-artifact-sheet={active?.id ?? ""} className="w-full max-w-none gap-0 overflow-hidden bg-[var(--oa-bg)] p-0">
            <SheetTitle className="sr-only">{label}</SheetTitle>
            {active ? <ArtifactView key={active.id} file={active} onClose={close} /> : null}
          </SheetContent>
        </Sheet>
      ) : null}
    </ArtifactHostProvider>
  );
}
