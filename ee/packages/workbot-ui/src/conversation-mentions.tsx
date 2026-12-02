"use client";

import type { ConversationReference } from "@openwork/types/conversation-references";
import { sanitizeConversationTitle } from "@openwork/types/conversation-references";
import type { MemberSession, MemberSessionComputer, MemberSessionListResponse } from "@openwork/types/den/remote-sessions";
import { Laptop, Lock, MessageSquare, X } from "lucide-react";

function emptyReason(data: MemberSessionListResponse | undefined, query: string): { locked: boolean; text: string } {
  if (query.trim()) return { locked: false, text: "No matching conversations." };
  if (data?.ceiling === "off") {
    return { locked: true, text: "Your organization turned off access to conversations on other devices." };
  }
  const hasEnabled = (data?.computers ?? []).some((computer: MemberSessionComputer) => computer.effectiveAccess !== "off");
  if (!hasEnabled) {
    return { locked: true, text: "No enabled devices yet. Allow access in OpenWork Settings › Devices." };
  }
  return { locked: false, text: "No conversations on your enabled devices yet." };
}

export function ConversationMentionMenu(props: {
  sessions: readonly MemberSession[];
  data: MemberSessionListResponse | undefined;
  query: string;
  loading: boolean;
  error: boolean;
  highlighted: number;
  onHighlight: (index: number) => void;
  onSelect: (session: MemberSession) => void;
  onRetry: () => void;
}) {
  const empty = emptyReason(props.data, props.query);
  return (
    <div
      role="listbox"
      aria-label="Conversations across your enabled devices"
      data-workbot-conversation-mentions
      onMouseDown={(event) => event.preventDefault()}
      className="mb-2 max-h-60 overflow-y-auto overscroll-contain rounded-[16px] bg-[var(--wb-surface)] p-1.5 shadow-[var(--wb-composer-shadow)]"
    >
      {props.loading && !props.data ? (
        <div role="status" aria-label="Loading conversations" className="flex flex-col gap-1.5 p-2">
          {[0, 1, 2].map((index) => (
            <div key={index} className="flex items-center gap-2.5 px-1 py-1">
              <span className="size-4 shrink-0 rounded bg-[var(--wb-chip)]" />
              <span className="flex flex-1 flex-col gap-1">
                <span className="h-3 w-40 max-w-full rounded bg-[var(--wb-chip)]" />
                <span className="h-2.5 w-24 rounded bg-[var(--wb-chip)]" />
              </span>
            </div>
          ))}
        </div>
      ) : props.error && !props.data ? (
        <div role="status" className="flex items-center justify-between gap-2 px-2.5 py-2 text-[12.5px] text-[var(--wb-muted)]">
          <span>Couldn&apos;t load your conversations.</span>
          <button
            type="button"
            onClick={props.onRetry}
            className="h-7 shrink-0 rounded-full px-2.5 text-[12px] font-medium text-[var(--wb-text)] hover:bg-[var(--wb-chip)] focus-visible:outline-none focus-visible:shadow-[var(--wb-focus)]"
          >
            Try again
          </button>
        </div>
      ) : props.sessions.length === 0 ? (
        <div role="status" className="flex items-center gap-2 px-2.5 py-2 text-[12.5px] text-[var(--wb-muted)]">
          {empty.locked ? <Lock size={13} strokeWidth={1.75} aria-hidden className="shrink-0" /> : null}
          <span>{empty.text}</span>
        </div>
      ) : (
        props.sessions.map((session, index) => {
          const title = sanitizeConversationTitle(session.title);
          const meta = [session.computerLabel, session.workspaceName].filter(Boolean).join(" · ");
          const active = index === props.highlighted;
          return (
            <button
              key={session.key}
              type="button"
              role="option"
              aria-selected={active}
              data-workbot-conversation-option={session.key}
              onMouseEnter={() => props.onHighlight(index)}
              onClick={() => props.onSelect(session)}
              className={`flex w-full min-w-0 items-start gap-2.5 rounded-[11px] px-2.5 py-2 text-left transition-colors duration-100 ${
                active ? "bg-[var(--wb-chip)] text-[var(--wb-text)]" : "text-[var(--wb-text)] hover:bg-[var(--wb-chip)]/60"
              }`}
            >
              <MessageSquare size={14} strokeWidth={1.75} aria-hidden className="mt-0.5 shrink-0 text-[var(--wb-muted)]" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] font-medium leading-[18px]">{title}</span>
                {meta ? (
                  <span className="flex items-center gap-1 truncate text-[11.5px] leading-4 text-[var(--wb-muted)]">
                    <Laptop size={11} strokeWidth={1.75} aria-hidden className="shrink-0" />
                    <span className="truncate">{meta}</span>
                  </span>
                ) : null}
              </span>
            </button>
          );
        })
      )}
    </div>
  );
}

export function ConversationReferenceChips(props: {
  references: readonly ConversationReference[];
  onRemove: (key: string) => void;
}) {
  if (props.references.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 px-1" data-workbot-conversation-chips>
      {props.references.map((reference) => (
        <span
          key={reference.key}
          className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full bg-[var(--wb-chip)] pl-2.5 pr-1 text-[12px] text-[var(--wb-text)]"
          title={reference.computerLabel ? `${reference.title} (${reference.computerLabel})` : reference.title}
        >
          <MessageSquare size={12} strokeWidth={1.75} aria-hidden className="shrink-0 text-[var(--wb-muted)]" />
          <span className="truncate font-medium">{reference.title}</span>
          {reference.computerLabel ? <span className="truncate text-[var(--wb-muted)]">· {reference.computerLabel}</span> : null}
          <button
            type="button"
            onClick={() => props.onRemove(reference.key)}
            aria-label={`Remove ${reference.title}`}
            className="grid size-5 shrink-0 place-items-center rounded-full text-[var(--wb-muted)] hover:bg-[var(--wb-surface)] hover:text-[var(--wb-text)] focus-visible:outline-none focus-visible:shadow-[var(--wb-focus)]"
          >
            <X size={12} strokeWidth={1.75} aria-hidden />
          </button>
        </span>
      ))}
    </div>
  );
}

export function SentConversationReferences({ references }: { references?: readonly ConversationReference[] }) {
  if (!references?.length) return null;
  return (
    <div className="flex flex-wrap justify-end gap-1.5" data-workbot-sent-conversations>
      {references.map((reference) => (
        <span
          key={reference.key}
          className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-full bg-[var(--wb-chip)] px-2.5 text-[11.5px] text-[var(--wb-text)]"
          title={reference.computerLabel ? `${reference.title} (${reference.computerLabel})` : reference.title}
        >
          <MessageSquare size={11.5} strokeWidth={1.75} aria-hidden className="shrink-0 text-[var(--wb-muted)]" />
          <span className="truncate font-medium">{reference.title}</span>
          {reference.computerLabel ? <span className="truncate text-[var(--wb-muted)]">· {reference.computerLabel}</span> : null}
        </span>
      ))}
    </div>
  );
}
