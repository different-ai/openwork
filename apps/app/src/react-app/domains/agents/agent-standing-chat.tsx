import { Fragment, useCallback, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LockKeyhole } from "lucide-react";
import { ArtifactCards } from "@openwork/artifacts";
import { CONVERSATION_REFERENCES_MAX, type ConversationReference } from "@openwork/types/conversation-references";
import { personalAgentStandingChatSchema, type PersonalAgentStandingChat, type SendPersonalAgentChatMessage } from "@openwork/types/den/personal-agents";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { DenApiError } from "@/app/lib/den";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/i18n";
import { JumpToLatestOverlay } from "@/react-app/design-system/jump-to-latest-overlay";
import { RemoteTranscriptView } from "@/react-app/design-system/readonly-transcript-view";
import { readOrgFeatureSnapshot } from "@/react-app/infra/org-feature-query";
import { useLocal } from "@/react-app/kernel/local-provider";
import type { TextComposerConversationMentions } from "@/react-app/kernel/text-composer-slot";

import { AgentArtifactSurface, AgentDesktopBar, AgentDesktopCards } from "./agent-artifacts";
import { useAgentImages, type AgentDraftImage } from "./use-agent-images";
import { AgentChatDock } from "./agent-chat-dock";
import { couldNotReachCloud, saveAgentData, useSavedAgentData } from "./agent-saved-data";
import { AgentStarterChoices } from "./agent-greeting";
import { agentChatFor, agentChatKey, takeBackDesktop, useAgentChatStore } from "./agent-chat-store";
import { agentFeatureSnapshotKey } from "./agents-extension";
import { AGENT_ROW_INSET } from "./agent-run-result";
import { AgentRunStack } from "./agent-run-stack";
import { AGENT_CHAT_RUN_GROUP_LIMIT, agentThreadTimeline, APPROVAL_CONTINUE_PREFIX } from "./agent-thread-messages";
import { useAgentThreadScroll } from "./agent-thread-scroll";
import { AgentChangeRequest } from "./agent-change-request";
import { agentConnectorIdentities } from "./agent-connection-logo";
import { AgentToolReceipt, canDecideAgentToolRequest, isVisibleAgentRequest } from "./agent-tool-request";
import { AgentToolReceipts } from "./agent-tool-receipts";
import { groupToolReceipts, toolReceipt } from "./agent-tool-receipts-model";
import { useAgentsRuntime, type AgentsRuntime } from "./agents-runtime";
import { useAgentToolsQuery } from "./use-agent-permissions";
import { agentsQueryRoot, isActiveRun, standingThreadKey, useAgentDetail, useAgentRequestsQuery, useAgentRunsQuery } from "./use-agents";

type ThreadSend = { input: SendPersonalAgentChatMessage; createdAt: number; images?: AgentDraftImage[] };

const SAVE_WHILE_REPLYING_MS = 10_000;

export function AgentStandingChat({ sessionId, locked }: { sessionId: string; locked: boolean }) {
  const runtime = useAgentsRuntime();
  const chat = useAgentChatStore((state) => agentChatFor(state.chats, runtime, sessionId));
  if (locked || !runtime || !chat?.agentId) {
    return <PublicPart path="agents.chat.locked" value={{}}>
      <div role="status" data-agent-thread-locked className="flex h-full items-center justify-center gap-2 px-5 text-sm text-dls-secondary">
        <LockKeyhole aria-hidden="true" className="size-4 shrink-0" />
        {t("agents.chat_unverified")}
      </div>
    </PublicPart>;
  }
  const threadKey = agentChatKey(runtime, chat.agentId);
  return <StandingThread key={threadKey} threadKey={threadKey} runtime={runtime} agentId={chat.agentId} sessionId={sessionId}
    name={chat.agentName ?? t("agents.new")} />;
}

function StandingThread({ runtime, agentId, sessionId, name, threadKey }: { runtime: AgentsRuntime; agentId: string; sessionId: string; name: string; threadKey: string }) {
  const queryClient = useQueryClient();
  const local = useLocal();
  const agent = useAgentDetail(runtime, agentId);
  const displayName = agent?.agent.name ?? name;
  const catalog = useAgentToolsQuery(runtime, agentId).data;
  const connectorIdentities = useMemo(() => agentConnectorIdentities(catalog, runtime.connectorIdentities), [catalog, runtime.connectorIdentities]);
  const paused = Boolean(agent?.agent.pausedAt);
  const sendInProgress = useRef(false);
  const [text, setText] = useState("");
  const [starterSelection, setStarterSelection] = useState(0);
  const [references, setReferences] = useState<ConversationReference[]>([]);
  const images = useAgentImages(runtime, agentId);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [queued, setQueued] = useState<ThreadSend | null>(null);
  const held = useRef<ThreadSend | null>(null);
  const hadRunning = useRef(false);
  const features = useQuery({
    queryKey: agentFeatureSnapshotKey(runtime),
    queryFn: () => readOrgFeatureSnapshot(runtime.client, runtime.organizationId),
    staleTime: 30_000,
    retry: false,
  });
  const conversationMentionsEnabled = features.data?.conversationMentions === true;
  const artifactsEnabled = features.data?.personalAgents === true;
  const desktopEnabled = features.data?.personalAgents === true;
  const computerEnabled = catalog?.connections.some((connection) => connection.connectionId === "computer" && !connection.blocked) ?? false;
  const desktopOpen = useAgentChatStore((state) => state.sides[threadKey]?.opened?.kind === "desktop");
  const sessionsQuery = useQuery({
    queryKey: [...agentsQueryRoot(runtime), "member-sessions"],
    queryFn: ({ signal }) => runtime.client.listMemberSessions(runtime.organizationId, signal),
    enabled: conversationMentionsEnabled && mentionOpen,
    staleTime: 15_000,
    retry: 1,
  });
  const addReference = useCallback((reference: ConversationReference) => {
    setReferences((current) => {
      if (current.some((item) => item.key === reference.key) || current.length >= CONVERSATION_REFERENCES_MAX) return current;
      return [...current, reference];
    });
  }, []);
  const removeReference = useCallback((key: string) => {
    setReferences((current) => current.filter((item) => item.key !== key));
  }, []);
  const conversationMentions = useMemo<TextComposerConversationMentions | undefined>(
    () => (conversationMentionsEnabled ? {
      enabled: true,
      sessions: sessionsQuery.data?.sessions ?? [],
      data: sessionsQuery.data,
      loading: sessionsQuery.isPending,
      error: sessionsQuery.isError,
      onOpenChange: setMentionOpen,
      onRetry: () => void sessionsQuery.refetch(),
      references,
      onAddReference: addReference,
      onRemoveReference: removeReference,
    } : undefined),
    [conversationMentionsEnabled, sessionsQuery.data, sessionsQuery.isPending, sessionsQuery.isError, sessionsQuery.refetch, references, addReference, removeReference],
  );
  const hold = (message: ThreadSend | null) => {
    held.current = message;
    setQueued(message);
  };
  const queryKey = standingThreadKey(runtime, agentId);
  const send = useMutation({
    mutationFn: ({ input }: ThreadSend) => runtime.client.sendPersonalAgentThreadMessage(runtime.organizationId, agentId, input),
    retry: false,
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    onError: (error, { input, images: sentImages }) => {
      const isApprovalContinue = input.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX);
      if (isApprovalContinue && error instanceof DenApiError && error.status === 409 && error.code === "personal_agent_chat_busy") {
        if (!held.current || held.current.input.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX)) {
          hold({ input, createdAt: Date.now() });
        }
        return;
      }
      if (!isApprovalContinue) {
        if (input.handBack) useAgentChatStore.getState().setSide(threadKey, { held: true });
        if (sentImages?.length) images.restore(sentImages);
        setText((current) => current.trim() ? current : input.message);
        const previousReferences = input.references;
        if (previousReferences?.length) setReferences((current) => current.length ? current : [...previousReferences]);
      }
    },
    onSuccess: ({ turn }) => {
      if (!turn.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX)) {
        setText((current) => current.trim() === turn.message ? "" : current);
      }
      queryClient.setQueryData<PersonalAgentStandingChat>(queryKey, (data) => {
        if (data?.turns.some((entry) => entry.clientMessageId === turn.clientMessageId)) return data;
        return { turns: [...(data?.turns ?? []), turn] };
      });
    },
    onSettled: () => {
      sendInProgress.current = false;
      void queryClient.invalidateQueries({ queryKey: agentsQueryRoot(runtime) });
    },
  });
  const thread = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const data = await runtime.client.getPersonalAgentThread(runtime.organizationId, agentId, signal);
      const nowRunning = data.turns.some((turn) => turn.status === "running");
      saveAgentData(queryKey, data, nowRunning ? { minIntervalMs: SAVE_WHILE_REPLYING_MS } : undefined);
      if (hadRunning.current && !nowRunning) {
        void queryClient.invalidateQueries({ queryKey: agentsQueryRoot(runtime) });
      }
      hadRunning.current = nowRunning;
      const waiting = held.current;
      if (waiting && !paused && !sendInProgress.current && !nowRunning) {
        sendInProgress.current = true;
        hold(null);
        setTimeout(() => send.mutate(waiting), 0);
      }
      return data;
    },
    retry: false,
    refetchInterval: (query) => (
      query.state.data?.turns.some((turn) => turn.status === "running") || held.current !== null ? 1_500 : 15_000
    ),
  });
  useSavedAgentData(queryKey, personalAgentStandingChatSchema, true);
  const unreachable = thread.data !== undefined && (thread.fetchStatus === "paused" || (thread.isError && couldNotReachCloud(thread.error)));
  const running = !unreachable && (thread.data?.turns.some((turn) => turn.status === "running") ?? false);
  const submitted = send.variables?.input;
  const confirmed = submitted && thread.data?.turns.some((turn) => turn.clientMessageId === submitted.clientMessageId);
  const pending = send.isPending && !confirmed ? send.variables : queued ?? undefined;
  const retryingApprovalBusy = Boolean(
    submitted?.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX)
    && queued?.input.clientMessageId === submitted.clientMessageId,
  );
  const uncertain = send.isError && !confirmed && !retryingApprovalBusy;
  const runsActive = agent?.routines.some((routine) => isActiveRun(routine.latestRun)) ?? false;
  const runs = useAgentRunsQuery(runtime, agent ? agentId : null, runsActive);
  const requests = useAgentRequestsQuery(runtime, agent ? agentId : null, Boolean(agent?.openRequestCount), true, running);
  const answeredRequests = useMemo(() => agent ? (requests.data ?? []).filter((request) => !canDecideAgentToolRequest(request) && isVisibleAgentRequest(agent, request)) : [],
    [requests.data, agent]);
  const timeline = useMemo(() => agentThreadTimeline(thread.data?.turns ?? [], runs.data ?? [],
    pending ? { ...pending.input, createdAt: pending.createdAt } : null, answeredRequests, AGENT_CHAT_RUN_GROUP_LIMIT), [thread.data?.turns, runs.data, pending, answeredRequests]);
  const lastChat = timeline.findLast((item) => item.kind === "chat");
  const rows = useMemo(() => groupToolReceipts(timeline,
    (item) => agent && item.kind === "request" ? toolReceipt(agent, item.request) : null, (item) => item.key), [timeline, agent]);
  const scroll = useAgentThreadScroll();
  const draft = confirmed && send.isError && text.trim() === submitted?.message ? "" : text;
  const disabled = thread.isPending || thread.isError || unreachable || paused;
  const busy = running || send.isPending;
  function submit() {
    const message = draft.trim();
    if (disabled || images.busy || (!message && !images.items.length)) return;
    scroll.jumpToLatest("auto");
    const attached = conversationMentionsEnabled && references.length > 0 ? references : [];
    if (busy || queued) {
      const queuedUserMessage = queued && !queued.input.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX) ? queued : null;
      const mergedImages = [...(queuedUserMessage?.images ?? []), ...images.items];
      if (mergedImages.length > 4) return;
      const joined = queuedUserMessage ? `${queuedUserMessage.input.message}\n\n${message}` : message;
      if (joined.length > 16_000) return;
      const tookBack = takeBackDesktop(threadKey);
      if (tookBack) {
        void runtime.client.runPersonalAgentThreadDesktopAction(runtime.organizationId, agentId, { action: "continue" }).catch(() => null);
      }
      const handBack = tookBack || queuedUserMessage?.input.handBack === true;
      const mergedReferences = [...(queuedUserMessage?.input.references ?? []), ...attached]
        .filter((item, index, list) => list.findIndex((other) => other.key === item.key) === index)
        .slice(0, CONVERSATION_REFERENCES_MAX);
      hold({
        input: {
          message: joined,
          ...(mergedImages.length ? { attachments: mergedImages.map(({ url: _url, ...image }) => image) } : {}),
          clientMessageId: queuedUserMessage?.input.clientMessageId ?? crypto.randomUUID(),
          ...(mergedReferences.length > 0 ? { references: mergedReferences } : {}),
          ...(handBack ? { handBack: true } : {}),
        },
        images: mergedImages,
        createdAt: queuedUserMessage?.createdAt ?? Date.now(),
      });
      setText("");
      images.clear();
      setReferences([]);
      return;
    }
    if (sendInProgress.current || message.length > 16_000) return;
    sendInProgress.current = true;
    const handBack = takeBackDesktop(threadKey);
    send.mutate({
      input: {
        message,
        ...(images.items.length ? { attachments: images.items.map(({ url: _url, ...image }) => image) } : {}),
        clientMessageId: uncertain && submitted?.message === message && JSON.stringify(submitted.attachments ?? []) === JSON.stringify(images.items.map(({ url: _url, ...image }) => image)) ? submitted.clientMessageId : crypto.randomUUID(),
        ...(attached.length > 0 ? { references: attached } : {}),
        ...(handBack ? { handBack: true } : {}),
      },
      images: [...images.items],
      createdAt: Date.now(),
    });
    images.clear();
    setText("");
    setReferences([]);
  }
  function continueAfterApproval(requestId: string) {
    if (disabled) return;
    scroll.jumpToLatest("auto");
    const clientMessageId = `${APPROVAL_CONTINUE_PREFIX}${requestId.replace(/[^A-Za-z0-9_-]/g, "_").toLowerCase()}`;
    const message = "Approved — continue with the previous request.";
    if (busy || queued || sendInProgress.current) {
      if (!queued || queued.input.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX)) {
        hold({ input: { message, clientMessageId }, createdAt: Date.now() });
      }
      return;
    }
    sendInProgress.current = true;
    send.mutate({ input: { message, clientMessageId }, createdAt: Date.now() });
  }

  return <AgentArtifactSurface
    runtime={runtime}
    agentId={agentId}
    sessionId={sessionId}
    agentName={displayName}
    turns={thread.data?.turns ?? []}
    enabled={artifactsEnabled}
    desktopEnabled={desktopEnabled && computerEnabled}
  >
    <div data-agent-thread className="flex h-full min-h-0 flex-col">
      {desktopEnabled && computerEnabled && !desktopOpen ? <AgentDesktopBar agentName={displayName} /> : null}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          ref={scroll.containerRef}
          role="log"
          aria-label={t("agents.chat_transcript")}
          className="min-h-0 flex-1 overflow-y-auto px-3 sm:px-5"
          onScroll={scroll.onScroll}
          onWheel={scroll.onWheel}
          onTouchMove={scroll.onTouchMove}
          onPointerDown={scroll.onPointerDown}
          onKeyDown={scroll.onKeyDown}
        >
          <div ref={scroll.contentRef} className="flex w-full flex-col gap-5 py-4">
          {thread.isPending ? <PublicPart path="agents.chat.loading" value={{ label: t("agents.chat_loading") }}>
            {({ label }) => <div role="status" aria-label={label} className={`${AGENT_ROW_INSET} flex flex-col gap-4`}>
              <Skeleton className="h-9 w-40 self-end rounded-2xl" />
              <Skeleton className="h-4 w-56 max-w-full" />
            </div>}
          </PublicPart> : !thread.isError && timeline.length === 0 ?
            <div className={`${AGENT_ROW_INSET} flex flex-col gap-3`}>
              <PublicPart path="agents.chat.empty" value={{ starter: agent?.routines.length === 0 }}>
                <p className="w-fit max-w-[92%] rounded-3xl border border-dls-border bg-dls-surface px-4 py-2.5 text-sm leading-6 text-dls-text">{agent?.routines.length === 0 ? t("agents.greeting") : t("agents.chat_empty", { name: displayName })}</p>
              </PublicPart>
              {agent?.role === "owner" && agent.routines.length === 0 && !disabled && !draft.trim() && starterSelection === 0 && <AgentStarterChoices onSelect={(prompt) => {
                setText(prompt);
                setStarterSelection((current) => current + 1);
              }} />}
            </div> : null}
          {rows.map((row, index) => {
            if (row.kind === "receipts") {
              return agent && <div key={row.key} className={AGENT_ROW_INSET}>
                <AgentToolReceipts agent={agent} receipts={row.receipts} answered={index < rows.length - 1} />
              </div>;
            }
            const item = row.item;
            return item.kind === "request"
            ? agent && <div key={item.key} className={AGENT_ROW_INSET}>
              {item.request.kind === "tool" ? <AgentToolReceipt agent={agent} request={item.request} answered={index < rows.length - 1} />
                : <AgentChangeRequest runtime={runtime} agent={agent} request={item.request} />}
            </div>
            : item.kind === "chat"
            ? <Fragment key={item.key}>
              {item.inputs?.length ? <div className={AGENT_ROW_INSET}><ArtifactCards files={item.inputs} /></div> : null}
              <RemoteTranscriptView threadKey={`${threadKey}:${item.key}`} messages={item.messages}
                running={item === lastChat && (running || Boolean(pending))} showThinking={local.prefs.showThinking} developerMode={false} assistantBubbles connectorIdentities={connectorIdentities} />
              {desktopEnabled && item.desktop ? (
                <div className={AGENT_ROW_INSET}>
                  <AgentDesktopCards
                    turnId={item.desktop.turnId}
                    title={item.desktop.title}
                    activity={item.desktop.activity}
                    watchable={computerEnabled}
                  />
                </div>
              ) : null}
              {artifactsEnabled && item.outputs && item.outputs.length > 0 ? (
                <div className={AGENT_ROW_INSET}>
                  <ArtifactCards files={item.outputs} />
                </div>
              ) : null}
            </Fragment>
            : agent && <AgentRunStack key={item.key} runtime={runtime} agentId={agentId} role={agent.role} latest={item.run} earlier={item.earlier}
              nameOf={(automationId) => agent.routines.find((routine) => routine.id === automationId)?.name ?? displayName} />;
          })}
          {requests.isError && <p className={`${AGENT_ROW_INSET} text-xs text-dls-secondary`}>{t("agents.requests_unavailable")}</p>}
          </div>
        </div>
        <PublicPart path="agents.chat.jump" active={scroll.showJumpToLatest} value={{ invoke: () => scroll.jumpToLatest("smooth") }}>
          {({ invoke }) => <JumpToLatestOverlay visible={scroll.showJumpToLatest} onJumpToLatest={invoke} />}
        </PublicPart>
      </div>
      <AgentChatDock images={images} sessionId={sessionId} name={displayName} draft={draft} onDraftChange={setText} focusRequest={starterSelection}
        onSend={submit} disabled={disabled} sending={false}
        onStop={running ? async () => {
          await runtime.client.stopPersonalAgentThread(runtime.organizationId, agentId);
          await queryClient.invalidateQueries({ queryKey });
        } : undefined}
        onApprovalAllowed={continueAfterApproval}
        conversationMentions={conversationMentions}
        notice={<>
          {(thread.isError || unreachable) && <div role="alert" data-agent-chat-saved={unreachable ? "" : undefined} className="mb-2 flex items-center justify-between gap-3 px-2 text-sm text-dls-secondary">
            {unreachable ? t("agents.chat_saved_copy") : t("agents.chat_load_failed")}
            <PublicPart path="agents.chat.retry" value={{ label: t("common.retry"), saved: unreachable, invoke: () => void thread.refetch() }}>
              {({ label, invoke }) => (
                <Button variant="ghost" size="sm" type="button" onClick={invoke}>{label}</Button>
              )}
            </PublicPart>
          </div>}
          {uncertain && <p role="alert" className="mb-2 px-2 text-sm text-dls-secondary">{t("agents.chat_send_failed")}</p>}
          {queued && !queued.input.clientMessageId.startsWith(APPROVAL_CONTINUE_PREFIX) && <p role="status" data-agent-queued className="mb-2 px-2 text-sm text-dls-secondary">{t("agents.chat_queued", { name: displayName })}</p>}
          {paused && <p role="status" className="mb-2 px-2 text-sm text-dls-secondary">{t("agents.panel_admin_paused")}</p>}
        </>}
      />
    </div>
  </AgentArtifactSurface>;
}
