import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import type { DynamicToolUIPart, UIMessage } from "ai";
import { PanelRightOpen } from "lucide-react";
import { useMessageList } from "@/components/chat/message-list-provider";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { usePanelSessionFor } from "@/react-app/kernel/panel-session-context";
import { useCloudArtifactHost } from "@/react-app/kernel/cloud-artifact-host";
import { useHostedWebRuntime } from "@/react-app/kernel/hosted-web-runtime";
import { cloudArtifactReference } from "@/components/chat/mcp-app-frame";
import type { McpAppOrigin } from "@/components/chat/mcp-app-origin";
import { useAppsIdentity } from "./use-apps";
import { usePanelTabStore } from "../session/panel/panel-tab-store";
import { useUiStateStore } from "@/react-app/shell/ui-state-store";
import { appCreationRuns, appRead } from "./app-creation-progress";
import { BuiltAppCatalogSync } from "./built-app-catalog-sync";
import {
  builtAppPreview,
  isAppBuilderPart,
  latestBuiltAppParts,
} from "./built-mcp-app-model";

const LatestBuiltAppPartsContext = createContext<DynamicToolUIPart[]>([]);
const CloudArtifactOriginContext = createContext<McpAppOrigin | null>(null);

function HostedArtifactOrigin({ children }: { children: ReactNode }) {
  const host = useCloudArtifactHost(useAppsIdentity());
  const { readOnly } = useMessageList();
  const origin = useMemo(() => host ? { ...host, sessionId: null, readOnly } : null, [host, readOnly]);
  return <CloudArtifactOriginContext.Provider value={origin}>{children}</CloudArtifactOriginContext.Provider>;
}

export function BuiltAppChatPreview({ part, compact = false }: { part: DynamicToolUIPart; compact?: boolean }) {
  const { sessionId, mcpAppOrigin } = useMessageList();
  const panelSessionId = usePanelSessionFor(sessionId);
  const latestParts = useContext(LatestBuiltAppPartsContext);
  const cloudOrigin = useContext(CloudArtifactOriginContext);
  const app = builtAppPreview(part);
  if (!app) return null;
  const currentPart = latestParts.find(candidate => builtAppPreview(candidate)?.appId === app.appId) ?? part;
  const currentApp = builtAppPreview(currentPart) ?? app;
  const origin = cloudArtifactReference(currentPart) ? cloudOrigin : mcpAppOrigin;
  return (
    <div
      className={compact ? "flex shrink-0 items-center" : "mt-2 flex items-center gap-2 text-sm"}
      data-built-app-result={app.appId}
    >
      {!compact ? <span className="min-w-0 flex-1 truncate">{app.title}</span> : null}
      <PublicPart path="catalog.preview.open" value={{ Icon: PanelRightOpen, label: compact ? "Open" : "Open preview", inline: compact, disabled: !origin }}>
        {({ Icon, label }) => (
          <Button
            variant="ghost"
            size={compact ? "xs" : "sm"}
            aria-label="Open preview"
            disabled={!origin}
            onClick={() => {
              if (!origin) return;
              usePanelTabStore
                .getState()
                .openTab(panelSessionId, {
                  type: "mcp-app",
                  id: `mcp-app:${app.appId}`,
                  appId: app.appId,
                  label: currentApp.title,
                  part: currentPart,
                  origin,
                });
              useUiStateStore.getState().setSidePanelState(panelSessionId, "panel");
            }}
          >
            {!compact && <Icon className="size-4" />}
            {label}
          </Button>
        )}
      </PublicPart>
    </div>
  );
}

const autoOpened = new Set<string>();

type BuiltAppPreviewSyncProps = { messages: UIMessage[]; active: boolean; children?: ReactNode };

export function BuiltAppPreviewSync(props: BuiltAppPreviewSyncProps) {
  const runtime = useHostedWebRuntime();
  const sync = <SyncBuiltAppPreviews {...props} />;
  return runtime === "cloud" ? <HostedArtifactOrigin>{sync}</HostedArtifactOrigin> : sync;
}

function SyncBuiltAppPreviews({ messages, active, children }: BuiltAppPreviewSyncProps) {
  const { sessionId, mcpAppOrigin, readOnly } = useMessageList();
  const cloudOrigin = useContext(CloudArtifactOriginContext);
  const panelSessionId = usePanelSessionFor(sessionId);
  const seen = useRef<Set<string> | null>(null);
  const pending = useRef(new Set<string>());
  const latestParts = useMemo(() => latestBuiltAppParts(messages), [messages]);
  useEffect(() => {
    const updating = new Set<string>();
    const latestTurn = messages.slice(Math.max(0, messages.findLastIndex(message => message.role === "user")));
    if (active) {
      for (const message of latestTurn) for (const part of message.parts) {
        if (part.type !== "dynamic-tool" || !/(?:^|_)update_app$/.test(part.toolName) || (part.state !== "input-streaming" && part.state !== "input-available")) continue;
        const appId = part.input && typeof part.input === "object" ? Reflect.get(part.input, "appId") : null;
        if (typeof appId === "string") updating.add(appId);
      }
      for (const run of appCreationRuns(latestTurn, true)) {
        const read = run.intent?.kind === "edit" ? appRead(run.intent.part) : null;
        if (read) updating.add(read.appId);
      }
    }
    const state = usePanelTabStore.getState();
    const session = state.sessions[panelSessionId];
    if (session?.tabs.some(tab => tab.type === "mcp-app" && Boolean(tab.updating) !== updating.has(tab.appId))) {
      usePanelTabStore.setState({ sessions: { ...state.sessions, [panelSessionId]: { ...session, tabs: session.tabs.map(tab => tab.type === "mcp-app" ? { ...tab, updating: updating.has(tab.appId) } : tab) } } });
    }
    for (const message of messages)
      for (const part of message.parts) {
        if (
          active &&
          part.type === "dynamic-tool" &&
          (isAppBuilderPart(part) || (cloudOrigin && part.toolName === "execute_capability")) &&
          (part.state === "input-streaming" || part.state === "input-available")
        )
          pending.current.add(part.toolCallId);
      }
    if (!mcpAppOrigin && !cloudOrigin) return;
    const parts = latestParts.filter(part => cloudArtifactReference(part) ? cloudOrigin : mcpAppOrigin);
    const previous = seen.current;
    const current = new Set(
      parts.map(
        (part) => `${part.toolCallId}:${builtAppPreview(part)?.revisionId}`,
      ),
    );
    seen.current = new Set([...(previous ?? []), ...current]);
    const turnCalls = new Set(latestTurn.flatMap(message => message.parts.flatMap(part => part.type === "dynamic-tool" ? [part.toolCallId] : [])));
    for (const part of parts) {
      const app = builtAppPreview(part);
      const origin = cloudArtifactReference(part) ? cloudOrigin : mcpAppOrigin;
      if (!app || !origin) continue;
      const id = `mcp-app:${app.appId}`;
      const tab = usePanelTabStore
        .getState()
        .sessions[panelSessionId]?.tabs.find((tab) => tab.id === id);
      const buildKey = JSON.stringify([panelSessionId, part.toolCallId, app.revisionId]);
      const fresh =
        !autoOpened.has(buildKey) &&
        (((active || pending.current.has(part.toolCallId)) &&
          previous !== null &&
          !previous.has(`${part.toolCallId}:${app.revisionId}`)) ||
          (active && turnCalls.has(part.toolCallId)));
      pending.current.delete(part.toolCallId);
      if (tab || (fresh && !readOnly)) {
        const activeTabId =
          usePanelTabStore.getState().sessions[panelSessionId]?.activeTabId ?? null;
        usePanelTabStore
          .getState()
          .openTab(panelSessionId, {
            type: "mcp-app",
            id,
            appId: app.appId,
            updating: updating.has(app.appId),
            label: app.title,
            part,
            origin,
          });
        if (!fresh)
          usePanelTabStore.getState().selectTab(panelSessionId, activeTabId);
        if (fresh && !readOnly) {
          autoOpened.add(buildKey);
          useUiStateStore.getState().setSidePanelState(panelSessionId, "panel");
        }
      }
    }
  }, [messages, latestParts, mcpAppOrigin, cloudOrigin, readOnly, sessionId, panelSessionId, active]);
  return <LatestBuiltAppPartsContext.Provider value={latestParts}>
    {mcpAppOrigin ? <BuiltAppCatalogSync messages={messages} /> : null}
    {children}
  </LatestBuiltAppPartsContext.Provider>;
}
