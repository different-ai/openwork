import {
  filterMemberSessions,
  memberSessionToConversationReference,
  sanitizeConversationTitle,
} from "@openwork/types/conversation-references";
import type { MemberSession } from "@openwork/types/den/remote-sessions";
import { Laptop, Lock, MessageSquare, X } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { useNativeDictation } from "@openwork/ui/react";
import { flushSync } from "react-dom";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { useComposerPermissions } from "@/react-app/kernel/desktop-permissions";
import { t } from "@/i18n";
import type { TextComposerConversationMentions, TextComposerProps } from "@/react-app/kernel/text-composer-slot";

import { QuestionPanel } from "../../modals/question-modal";
import { promptEditorSelector, requestPromptFocus } from "./prompt-focus";
import { ComposerFrame } from "./composer-frame";
import { ExtensionSurface } from "./extension-surface";
import { ComposerSendButton } from "./composer-send-button";
import { ComposerSuggestionMenu, composerSuggestionRowClass } from "./composer-suggestion-menu";
import { LexicalPromptEditor, type LexicalPromptEditorHandle } from "./editor";
import type { MentionTrigger } from "./mention-suggestions";

import { NativeDictationControl } from "./native-dictation-control";
import { useDesktopSpeechDictation } from "./desktop-speech-dictation";
import { startNativeDictation } from "./start-native-dictation";
import { TextComposerTools } from "./text-composer-tools";

const NO_MENTIONS = {};

function emptyMentionReason(mentions: TextComposerConversationMentions, query: string) {
  if (query.trim()) return { locked: false, text: t("agents.mentions_empty_search") };
  if (mentions.data?.ceiling === "off") return { locked: true, text: t("agents.mentions_empty_org_off") };
  const hasEnabled = (mentions.data?.computers ?? []).some((computer) => computer.effectiveAccess !== "off");
  if (!hasEnabled) return { locked: true, text: t("agents.mentions_empty_devices_off") };
  return { locked: false, text: t("agents.mentions_empty") };
}

export function TextComposer({
  images,
  scope,
  tools,
  label,
  draft,
  focusRequest,
  onDraftChange,
  onSend,
  disabled,
  sending,
  question,
  topAccessory,
  status,
  sendLabel,
  onStop,
  conversationMentions,
}: TextComposerProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<LexicalPromptEditorHandle | null>(null);
  const latest = useRef({ scope, draft, disabled, sending, question, onDraftChange, onSend, images });
  latest.current = { scope, draft, disabled, sending, question, onDraftChange, onSend, images };
  const speech = useDesktopSpeechDictation();
  const permissions = useComposerPermissions("text");
  const allowFiles = useRef(permissions.attachments);
  allowFiles.current = permissions.attachments;
  const addImages = (source: "pick" | "paste" | "drop", files: File[]) => {
    if (!images || !files.length || disabled || sending || question) return;
    if (permissions[source]) images.onAdd(files);
    else toast.info(t("composer.attachments_unavailable"), { id: "composer-attachments" });
  };
  const dictation = useNativeDictation({
    enabled: permissions.dictate && !disabled && !sending && !question,
    scope,
    text: draft,
    onText: onDraftChange,
    selection: () => editorRef.current?.draftSelectionRange() ?? { start: draft.length, end: draft.length },
    focusInput: () => editorRef.current?.focus(),
    startNative: isDesktopRuntime() ? startNativeDictation : undefined,
    ...speech,
  });
  const voiceSubmissionPending = useRef(false);
  const [finishingVoice, setFinishingVoice] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const stopPending = useRef(false);
  const [mentionTrigger, setMentionTrigger] = useState<MentionTrigger | null>(null);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [highlighted, setHighlighted] = useState(0);

  const focusedRequest = useRef<{ scope?: string; request: number } | null>(null);
  const attachAnchor = useCallback((root: HTMLDivElement | null) => {
    anchorRef.current = root;
    if (!root || disabled || sending || question || focusRequest === undefined) return;
    if (focusRequest === 0 && window.matchMedia("(pointer: coarse)").matches) return;
    if (focusedRequest.current?.request === focusRequest && focusedRequest.current.scope === scope) return;
    const cancel = requestPromptFocus(() => root.querySelector<HTMLElement>(promptEditorSelector), {
      onSettled: () => { focusedRequest.current = { scope, request: focusRequest }; },
    });
    return () => { cancel(); anchorRef.current = null; };
  }, [disabled, sending, question, scope, focusRequest]);

  const mentionsEnabled = Boolean(conversationMentions?.enabled && !disabled && !sending && !question);
  const mentionOpen = mentionsEnabled && mentionTrigger !== null && dismissedAt !== mentionTrigger.offset;

  const selectedKeys = useMemo(
    () => new Set((conversationMentions?.references ?? []).map((item) => item.key)),
    [conversationMentions?.references],
  );
  const matchedSessions = useMemo(
    () => (mentionOpen && conversationMentions
      ? filterMemberSessions(conversationMentions.sessions, mentionTrigger.query, { excludeKeys: selectedKeys })
      : []),
    [mentionOpen, conversationMentions, mentionTrigger?.query, selectedKeys],
  );
  const activeIndex = highlighted < matchedSessions.length ? highlighted : 0;

  const notifyMentionOpen = useCallback((open: boolean) => {
    conversationMentions?.onOpenChange?.(open);
  }, [conversationMentions]);

  const handleInlineMentionChange = useCallback((trigger: MentionTrigger | null) => {
    if (!mentionsEnabled) {
      setMentionTrigger(null);
      notifyMentionOpen(false);
      return;
    }
    const nextDismissed = !trigger || (dismissedAt !== null && trigger.offset !== dismissedAt) ? null : dismissedAt;
    setMentionTrigger(trigger);
    setDismissedAt(nextDismissed);
    setHighlighted(0);
    notifyMentionOpen(trigger !== null && nextDismissed !== trigger.offset);
  }, [mentionsEnabled, dismissedAt, notifyMentionOpen]);

  const selectSession = useCallback((session: MemberSession) => {
    if (!conversationMentions) return;
    const reference = memberSessionToConversationReference(session);
    if (!reference) return;
    conversationMentions.onAddReference(reference);
    const updated = editorRef.current?.replaceInlineMentionWithText(`@${reference.title}`);
    if (updated !== null && updated !== undefined) onDraftChange(updated);
    setMentionTrigger(null);
    setDismissedAt(null);
    setHighlighted(0);
    notifyMentionOpen(false);
  }, [conversationMentions, onDraftChange, notifyMentionOpen]);

  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !mentionOpen && (dictation.localRecording || dictation.holdActive)) {
      event.preventDefault();
      event.stopPropagation();
      dictation.cancel();
      return;
    }
    if (!mentionOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissedAt(mentionTrigger.offset);
      notifyMentionOpen(false);
      return;
    }
    if (matchedSessions.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      setHighlighted((activeIndex + 1) % matchedSessions.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      setHighlighted((activeIndex - 1 + matchedSessions.length) % matchedSessions.length);
      return;
    }
    if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      event.stopPropagation();
      const chosen = matchedSessions[activeIndex] ?? matchedSessions[0];
      if (chosen) selectSession(chosen);
    }
  };

  const canSend = !disabled && !sending && !question && (draft.trim().length > 0 || Boolean(images?.items.length)) && !images?.busy;
  const canSubmitVoice = dictation.localRecording && dictation.state !== "starting";
  const combined = permissions.views?.composer === "combined" && permissions.dictate && dictation.available && !onStop && !sending && !stopping && !finishingVoice;
  const useMic = !canSend || dictation.active || dictation.localRecording || dictation.busy;
  const submit = async () => {
    if (disabled || sending || question || images?.busy || voiceSubmissionPending.current || dictation.holdActive) return;
    if (dictation.localRecording && dictation.state === "starting") return;
    voiceSubmissionPending.current = true;
    const currentScope = scope;
    const recording = dictation.localRecording;
    if (recording) setFinishingVoice(true);
    try {
      const text = recording ? await dictation.finish() : dictation.commit();
      const current = latest.current;
      if (text === null || current.scope !== currentScope || current.disabled || current.sending || current.question || (!text.trim() && !current.images?.items.length)) return;
      if (current.images?.items.length && !allowFiles.current) {
        toast.info(t("composer.attachments_unavailable"), { id: "composer-attachments" });
        return;
      }
      if (text !== current.draft) flushSync(() => current.onDraftChange(text));
      setMentionTrigger(null);
      setDismissedAt(null);
      notifyMentionOpen(false);
      await latest.current.onSend();
    } finally {
      voiceSubmissionPending.current = false;
      if (recording) setFinishingVoice(false);
    }
  };
  const stop = async () => {
    if (!onStop || stopPending.current) return;
    stopPending.current = true;
    setStopping(true);
    setStopFailed(false);
    try { await onStop(); }
    catch { setStopFailed(true); }
    finally { stopPending.current = false; setStopping(false); }
  };
  const insert = (text: string) => {
    const selection = editorRef.current?.draftSelectionRange() ?? { start: draft.length, end: draft.length };
    onDraftChange(`${draft.slice(0, selection.start)}${text}${draft.slice(selection.end)}`);
    editorRef.current?.focus();
  };

  const references = conversationMentions?.references ?? [];
  const empty = conversationMentions && mentionTrigger ? emptyMentionReason(conversationMentions, mentionTrigger.query) : null;

  return (
    <ComposerFrame topAccessory={<>
      {!question && permissions.runtime && <ExtensionSurface key={`${scope}:${permissions.runtime.key}`} runtime={permissions.runtime}
        draft={draft} disabled={disabled || sending} microphone={permissions.dictate} attachments={permissions.attachments} onChange={onDraftChange} />}
      {question ? <div data-composer-interaction="question"><QuestionPanel key={question.requestId} {...question} variant="composer" /></div> : null}
      {topAccessory}
    </>}>
      <div ref={attachAnchor}
        onPasteCapture={event => {
          const files = Array.from(event.clipboardData.files);
          if (!images || !files.length) return;
          event.preventDefault(); event.stopPropagation();
          addImages("paste", files);
        }}
        onDragOver={event => { if (images && event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={event => {
          if (!images || !event.dataTransfer.files.length) return;
          event.preventDefault(); event.stopPropagation();
          addImages("drop", Array.from(event.dataTransfer.files));
        }}
        onKeyDownCapture={handleKeyDownCapture} className="px-4 pt-3 pb-2">
        {conversationMentions && (
          <ComposerSuggestionMenu
            open={mentionOpen}
            quiet
            anchor={anchorRef}
            onDismiss={() => {
              setDismissedAt(mentionTrigger?.offset ?? -1);
              notifyMentionOpen(false);
            }}
          >
            <div role="listbox" aria-label={t("agents.mentions_label")} data-agent-conversation-mentions className="flex flex-col gap-0.5">
              {conversationMentions.loading && !conversationMentions.data ? (
                <div role="status" aria-label={t("agents.mentions_loading")} className="flex flex-col gap-2 px-2 py-2">
                  <Skeleton className="h-4 w-44" />
                  <Skeleton className="h-4 w-36" />
                </div>
              ) : conversationMentions.error && !conversationMentions.data ? (
                <div role="status" className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs text-dls-secondary">
                  <span>{t("agents.mentions_load_failed")}</span>
                  <Button variant="ghost" size="sm" type="button" onClick={conversationMentions.onRetry}>
                    {t("common.retry")}
                  </Button>
                </div>
              ) : matchedSessions.length === 0 ? (
                <div role="status" className="flex items-center gap-2 px-2 py-1.5 text-xs text-dls-secondary">
                  {empty?.locked ? <Lock aria-hidden="true" className="size-3.5 shrink-0" /> : null}
                  <span>{empty?.text}</span>
                </div>
              ) : (
                matchedSessions.map((session, index) => {
                  const title = sanitizeConversationTitle(session.title);
                  const meta = [session.computerLabel, session.workspaceName].filter(Boolean).join(" · ");
                  const active = index === activeIndex;
                  return (
                    <button
                      key={session.key}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-agent-conversation-option={session.key}
                      onMouseEnter={() => setHighlighted(index)}
                      onClick={() => selectSession(session)}
                      className={composerSuggestionRowClass(active)}
                    >
                      <MessageSquare aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-dls-secondary" />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate text-[13px] font-medium leading-snug text-dls-text">{title}</span>
                        {meta ? (
                          <span className="flex items-center gap-1 truncate text-xs text-dls-secondary">
                            <Laptop aria-hidden="true" className="size-3 shrink-0" />
                            <span className="truncate">{meta}</span>
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </ComposerSuggestionMenu>
        )}
        {references.length > 0 && conversationMentions ? (
          <div data-agent-conversation-chips className="mb-2 flex flex-wrap gap-1.5">
            {references.map((reference) => (
              <span
                key={reference.key}
                className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-md bg-dls-surface px-2 text-xs text-dls-text border border-dls-border"
                title={reference.computerLabel ? `${reference.title} (${reference.computerLabel})` : reference.title}
              >
                <MessageSquare aria-hidden="true" className="size-3 shrink-0 text-dls-secondary" />
                <span className="truncate font-medium">{reference.title}</span>
                {reference.computerLabel ? <span className="truncate text-dls-secondary">· {reference.computerLabel}</span> : null}
                <button
                  type="button"
                  onClick={() => conversationMentions.onRemoveReference(reference.key)}
                  aria-label={t("agents.mentions_remove", { title: reference.title })}
                  className="grid size-4 shrink-0 place-items-center rounded text-dls-secondary hover:text-dls-text"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        {images && <>
          <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden aria-label="Attach images"
            disabled={!permissions.pick || disabled || sending || Boolean(question) || images.busy}
            onChange={event => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ""; addImages("pick", files); }} />
          {images.items.length > 0 && <div className="mb-2 flex flex-wrap gap-2" data-agent-image-previews>
            {images.items.map(image => <div key={image.id} className="relative">
              <img src={image.url} alt={image.name} className="size-16 rounded-md object-cover border border-dls-border" />
              <button type="button" aria-label={`Remove ${image.name}`} disabled={disabled || sending || images.busy}
                onClick={() => images.onRemove(image.id)} className="absolute -right-1 -top-1 grid size-5 place-items-center rounded-full bg-dls-surface text-dls-text border border-dls-border"><X className="size-3" /></button>
            </div>)}
          </div>}
          {images.busy && <p role="status" className="mb-2 text-xs text-dls-secondary">Attaching images…</p>}
          {images.error && <p role="alert" className="mb-2 text-xs text-dls-secondary">{images.error}</p>}
        </>}
        <LexicalPromptEditor
          ref={editorRef}
          value={draft}
          mentions={NO_MENTIONS}
          readOnly={sending || Boolean(question)}
          submitDisabled={mentionOpen && matchedSessions.length > 0}
          ariaLabel={label}
          placeholder={label}
          onChange={dictation.edit}
          onInlineMentionChange={mentionsEnabled ? handleInlineMentionChange : undefined}
          onSubmit={submit}
        />
        <div data-composer-toolbar className="mt-2 flex items-center justify-end gap-2">
          {tools && <TextComposerTools tools={tools} disabled={disabled || sending || Boolean(question)} insert={insert} onAttach={images && permissions.pick ? () => fileInput.current?.click() : undefined}
            returnFocus={() => anchorRef.current?.querySelector<HTMLElement>("[contenteditable='true']") ?? null} />}
          <div className="me-auto min-w-0">
            {status && <p role="status" className="text-xs text-dls-secondary">{status}</p>}
            {stopFailed && <p role="alert" className="text-xs text-dls-secondary">Couldn’t stop the agent. Try again.</p>}
          </div>
          {permissions.dictate && (!combined || useMic) && <NativeDictationControl dictation={dictation} disabled={disabled || sending || Boolean(question)} text={draft} />}
          {(!combined || !useMic) && <ComposerSendButton
            mode={stopping ? "stopping" : sending || finishingVoice ? "preparing" : onStop ? "stop" : "send"}
            label={stopping ? t("composer.stopping") : !sending && onStop ? t("composer.stop") : sendLabel}
            disabled={stopping || sending || finishingVoice || (!onStop && !canSend && !canSubmitVoice)}
            ready={canSend}
            onClick={onStop ? () => void stop() : () => void submit()}
          />}
        </div>
      </div>
    </ComposerFrame>
  );
}
