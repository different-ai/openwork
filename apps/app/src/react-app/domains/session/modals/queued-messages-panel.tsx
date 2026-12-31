/** @jsxImportSource react */
import { ArrowUp, GripVertical, ListPlus, LoaderCircle, X } from "lucide-react";
import { motion, MotionConfig, Reorder, useDragControls } from "motion/react";
import { createContext, Fragment, memo, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";

import { ImageAttachmentBadge } from "@/components/chat/image-attachment-badge";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type { ComposerAttachment, ComposerDraft, ComposerPart } from "@/app/types";
import { AttachmentFileChip, ComposerBadgeChip, ComposerPillChip } from "@/components/chat/composer-pill";
import {
  agentBadge,
  fileMentionBadge,
  pastedTextBadge,
  type ComposerBadge,
} from "@/react-app/domains/session/surface/composer/composer-chips";
import {
  COMPOSER_DRAFT_TOKEN_RE,
  composerPillFromPart,
  parseComposerPillToken,
  type ComposerPill,
} from "@/react-app/domains/session/surface/composer/composer-pills";
import { decodeComposerMentionValue } from "@/react-app/domains/session/surface/composer/mention-encoding";
import { splitQueuedDraftsByPriority, type QueuedComposerItem } from "@/react-app/domains/session/surface/composer-state-store";

export type QueuedMessagesPanelProps = {
  items: QueuedComposerItem[];
  onRemove: (id: string) => void;
  onSendNow?: (id: string) => void;
  onReorder?: (ids: string[]) => void;
  onRestore?: (id: string) => void;
  onEdit: (id: string, text: string) => void;
  sending?: boolean;
  sendingId?: string;
  requestState?: "stopping" | "checking" | "waiting" | "model" | "input" | "paused";
};

function isImageAttachment(attachment: ComposerAttachment) {
  return attachment.kind === "image" || attachment.mimeType.startsWith("image/");
}

function pastedLines(parts: ComposerPart[], label: string) {
  for (const part of parts) {
    if (part.type === "paste" && part.label === label) return part.lines;
  }
  return 1;
}

function mentionPill(parts: ComposerPart[], segment: string): ComposerPill | null {
  if (!segment.startsWith("@")) return null;
  const value = decodeComposerMentionValue(segment.slice(1));
  for (const part of parts) {
    if (part.type === "computer" && part.target === value) {
      return composerPillFromPart(part);
    }
  }
  return null;
}

function mentionBadge(parts: ComposerPart[], segment: string): ComposerBadge | null {
  if (!segment.startsWith("@")) return null;
  const value = decodeComposerMentionValue(segment.slice(1));
  for (const part of parts) {
    if (part.type === "agent" && part.name === value) return agentBadge(part.name);
    if (part.type === "file" && part.path === value) return fileMentionBadge(part.path);
  }
  return null;
}

function QueuedDraftContent(props: { draft: ComposerDraft }) {
  const attachmentsById = new Map(props.draft.attachments.map((attachment) => [attachment.id, attachment]));
  const text = props.draft.text;
  if (!text.trim() && props.draft.attachments.length > 0) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {props.draft.attachments.map((attachment) => (
          <QueuedAttachmentChip key={attachment.id} attachment={attachment} />
        ))}
      </span>
    );
  }

  const nodes: ReactNode[] = [];
  let offset = 0;
  for (const segment of text.split(COMPOSER_DRAFT_TOKEN_RE)) {
    if (!segment) continue;
    const key = `${offset}:${segment}`;
    offset += segment.length;

    const attachmentMatch = segment.match(/^\[attachment (.+)\]$/);
    if (attachmentMatch?.[1]) {
      const attachment = attachmentsById.get(attachmentMatch[1]);
      if (attachment) {
        nodes.push(<QueuedAttachmentChip key={key} attachment={attachment} />);
        continue;
      }
    }

    const pasteMatch = segment.match(/^\[pasted text (.+)\]$/);
    if (pasteMatch?.[1]) {
      const lines = pastedLines(props.draft.parts, pasteMatch[1]);
      nodes.push(<ComposerBadgeChip key={key} badge={{ ...pastedTextBadge(lines), disclosure: false }} />);
      continue;
    }

    const pill = parseComposerPillToken(segment) ?? mentionPill(props.draft.parts, segment);
    if (pill) {
      nodes.push(<ComposerPillChip key={key} pill={pill} />);
      continue;
    }

    const mention = mentionBadge(props.draft.parts, segment);
    if (mention) {
      nodes.push(<ComposerBadgeChip key={key} badge={mention} />);
      continue;
    }

    nodes.push(
      <Fragment key={key}>{segment}</Fragment>,
    );
  }

  if (nodes.length === 0) {
    return (
      <span className="text-gray-10">
        {t("composer.queued_attachments_only", { count: props.draft.attachments.length })}
      </span>
    );
  }

  return <span className="inline">{nodes}</span>;
}

function QueuedAttachmentChip(props: { attachment: ComposerAttachment }) {
  if (isImageAttachment(props.attachment) && props.attachment.previewUrl) {
    return (
      <ImageAttachmentBadge
        src={props.attachment.previewUrl}
        alt={props.attachment.name}
        className="mx-0.5 align-middle"
      />
    );
  }

  return (
    <AttachmentFileChip
      filename={props.attachment.name}
      path={props.attachment.path}
      mime={props.attachment.mimeType}
      bytes={props.attachment.size}
      className="mx-0.5"
    />
  );
}

type QueueActions = Pick<QueuedMessagesPanelProps, "onEdit" | "onRemove" | "onSendNow" | "onRestore">;
const QueueActionsContext = createContext<QueueActions | null>(null);
const ignoreReorder = () => {};

function QueuedDraftRow(props: {
  item: QueuedComposerItem;
  ids: string[];
  index: number;
  position: number;
  onKeyboardMove: (position: number) => void;
  sending?: boolean;
  active?: boolean;
  requestState?: QueuedMessagesPanelProps["requestState"];
  canReorder: boolean;
  editing: boolean;
  setEditingId: (id: string | null) => void;
  onReorder?: (ids: string[]) => void;
}) {
  const actions = useContext(QueueActionsContext);
  if (!actions) throw new Error("QueuedDraftRow requires QueueActionsContext");
  const [draftText, setDraftText] = useState(props.item.draft.text);
  const [dragging, setDragging] = useState(false);
  const dragControls = useDragControls();
  const cancelDragOnRowRemoval = useCallback((row: HTMLLIElement | null) => {
    if (row) return () => dragControls.cancel();
  }, [dragControls]);
  const stopDragOnDisabledGrip = useCallback((handle: HTMLButtonElement | null) => {
    if (handle) dragControls.stop();
  }, [dragControls]);

  const commitEdit = () => {
    const next = draftText.trim();
    props.setEditingId(null);
    if (next && next !== props.item.draft.text) actions.onEdit(props.item.id, next);
  };

  return (
    <Reorder.Item
      value={props.item.id}
      layout="position"
      ref={cancelDragOnRowRemoval}
      drag="y"
      dragListener={false}
      dragControls={dragControls}
      dragMomentum={false}
      dragElastic={0}
      onDragStart={() => setDragging(true)}
      onDragEnd={() => setDragging(false)}
      transition={{ layout: { duration: 0.16, ease: "easeOut" } }}
      className="relative flex items-start gap-2 rounded-xl border border-gray-6 bg-gray-1 px-2 py-2.5 data-[dragging]:border-transparent data-[dragging]:bg-muted data-[dragging]:shadow-(--dls-card-shadow)"
      aria-busy={props.active || undefined}
      data-dragging={(props.canReorder && dragging) || undefined}
      data-queued-item-id={props.item.id}
    >
      {props.onReorder ? <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        ref={props.canReorder ? undefined : stopDragOnDisabledGrip}
        className="size-5.5 touch-none select-none rounded-md text-muted-foreground cursor-grab! active:cursor-grabbing! aria-disabled:cursor-default! aria-disabled:opacity-50"
        disabled={!props.canReorder}
        focusableWhenDisabled
        title={props.item.steer ? t("composer.queued_reorder_send_requested") : props.canReorder ? t("composer.queued_reorder") : undefined}
        aria-label={t("composer.queued_reorder_message", { position: props.position })}
        aria-keyshortcuts={props.canReorder ? "ArrowUp ArrowDown" : undefined}
        onPointerDown={(event) => {
          if (!props.canReorder || event.button !== 0 || !event.isPrimary) return;
          event.preventDefault();
          dragControls.start(event);
        }}
        onKeyDown={(event) => {
          if (!props.canReorder || dragging || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          event.stopPropagation();
          const to = props.index + (event.key === "ArrowUp" ? -1 : 1);
          if (to < 0 || to >= props.ids.length) return;
          const next = [...props.ids];
          [next[props.index], next[to]] = [next[to], next[props.index]];
          const handle = event.currentTarget;
          flushSync(() => {
            props.onReorder?.(next);
            props.onKeyboardMove(props.position + to - props.index);
          });
          handle.focus();
        }}
      >
        <GripVertical aria-hidden="true" />
      </Button> : null}
      <div className="min-w-0 flex-1">
        {props.editing ? (
          <textarea
            autoFocus
            disabled={props.sending}
            value={draftText}
            onChange={(event) => setDraftText(event.target.value)}
            onBlur={commitEdit}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setDraftText(props.item.draft.text);
                props.setEditingId(null);
                return;
              }
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                commitEdit();
              }
            }}
            className="min-h-16 w-full resize-y rounded-lg border border-gray-6 bg-gray-2 px-2 py-1.5 text-sm leading-5 text-gray-12 outline-none focus:border-gray-8"
            aria-label={t("composer.queued_edit")}
          />
        ) : (
          <button
            type="button"
            disabled={props.sending}
            onClick={() => {
              if (actions.onRestore) actions.onRestore(props.item.id);
              else {
                setDraftText(props.item.draft.text);
                props.setEditingId(props.item.id);
              }
            }}
            className="w-full whitespace-pre-wrap break-words rounded-md px-0.5 text-left text-sm leading-5 text-gray-11 hover:text-gray-12 disabled:pointer-events-none"
            title={t(actions.onRestore ? "composer.queue_restore_draft" : "composer.queued_edit")}
          >
            <QueuedDraftContent draft={props.item.draft} />
            {props.item.attachmentNames?.map((name, index) => <AttachmentFileChip key={`${name}:${index}`} filename={name} mime="application/octet-stream" className="mx-0.5" />)}
            {props.item.held && actions.onRestore ? <span className="block text-xs underline">{t("composer.queue_restore_draft")}</span> : null}
          </button>
        )}
        {props.item.held ? <span role="status" className="block px-0.5 text-xs text-gray-10">{t(props.item.held === "binding_changed" ? "composer.queue_computer_changed" : "composer.queue_not_sent")}</span> : null}
        {props.active || props.item.steer ? <span role="status" className="block px-0.5 text-xs text-gray-10">
          {props.requestState === "checking" ? t("composer.queue_checking")
            : props.requestState === "stopping" ? t("composer.queue_stopping")
            : props.active ? "Sending..."
            : props.requestState === "waiting" ? t("composer.queue_waiting")
            : props.requestState === "model" ? t("composer.queue_model")
            : props.requestState === "input" ? t("composer.queue_input")
            : props.requestState === "paused" && actions.onSendNow ? t("composer.queue_retry")
            : t("composer.queued_send_requested")}
        </span> : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {actions.onSendNow ? <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => actions.onSendNow?.(props.item.id)}
          className="size-5.5 rounded-md text-muted-foreground hover:bg-gray-3"
          title={props.active ? "Sending..." : t("composer.queued_send_now")}
          aria-label={props.active ? "Sending..." : t("composer.queued_send_now")}
        >
          {props.active ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <ArrowUp aria-hidden="true" />}
        </Button> : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => actions.onRemove(props.item.id)}
          disabled={props.sending}
          className="size-5.5 rounded-md text-muted-foreground hover:bg-gray-3"
          title={t("common.remove")}
          aria-label={t("common.remove")}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
    </Reorder.Item>
  );
}

const QueuedDraftList = memo(function QueuedDraftList({ items, sending, sendingId, requestState, onReorder }: Omit<QueuedMessagesPanelProps, keyof QueueActions>) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState({ serial: 0, text: "" });
  const { requested, pending } = useMemo(() => splitQueuedDraftsByPriority(items), [items]);
  const requestedIds = useMemo(() => requested.map((item) => item.id), [requested]);
  const pendingIds = useMemo(() => pending.map((item) => item.id), [pending]);
  const canReorder = Boolean(onReorder) && !sending && pendingIds.length > 1 && !items.some((item) => item.id === editingId);
  const reorderPending = (next: string[]) => {
    if (canReorder) onReorder?.([...requestedIds, ...next]);
  };
  const announce = (position: number) => setAnnouncement(({ serial }) => ({
    serial: serial + 1,
    text: t("composer.queued_reorder_moved", { position, total: items.length }),
  }));

  const row = (item: QueuedComposerItem, index: number, pinned: boolean) => (
    <QueuedDraftRow
      key={item.id}
      item={item}
      ids={pinned ? requestedIds : pendingIds}
      index={index}
      position={index + 1 + (pinned ? 0 : requestedIds.length)}
      sending={sending}
      active={sendingId === item.id}
      requestState={requestState}
      canReorder={!pinned && canReorder}
      editing={editingId === item.id}
      setEditingId={setEditingId}
      onReorder={onReorder ? reorderPending : undefined}
      onKeyboardMove={announce}
    />
  );

  return (
    <MotionConfig reducedMotion="user">
      <motion.div layoutScroll className="flex max-h-48 flex-col gap-2 overflow-auto px-4 py-3 [overflow-anchor:none]">
        {requestedIds.length > 0 && (
          <Reorder.Group axis="y" values={requestedIds} onReorder={ignoreReorder} className="flex flex-col gap-2">
            {requested.map((item, index) => row(item, index, true))}
          </Reorder.Group>
        )}
        {pendingIds.length > 0 && (
          <Reorder.Group axis="y" values={pendingIds} onReorder={reorderPending} className="flex flex-col gap-2">
            {pending.map((item, index) => row(item, index, false))}
          </Reorder.Group>
        )}
      </motion.div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        <span key={announcement.serial}>{announcement.text}</span>
      </div>
    </MotionConfig>
  );
});

export function QueuedMessagesPanel({ items, sending, sendingId, requestState, onReorder, onEdit, onRemove, onSendNow, onRestore }: QueuedMessagesPanelProps) {
  const actionsRef = useRef<QueueActions>({ onEdit, onRemove, onSendNow, onRestore });
  actionsRef.current = { onEdit, onRemove, onSendNow, onRestore };
  const canSendNow = Boolean(onSendNow);
  const canRestore = Boolean(onRestore);
  const actions = useMemo<QueueActions>(() => ({
    onEdit: (id, text) => actionsRef.current.onEdit(id, text),
    onRemove: (id) => actionsRef.current.onRemove(id),
    onSendNow: canSendNow ? (id) => actionsRef.current.onSendNow?.(id) : undefined,
    onRestore: canRestore ? (id) => actionsRef.current.onRestore?.(id) : undefined,
  }), [canRestore, canSendNow]);
  if (items.length === 0) return null;

  return (
    <div className="overflow-hidden border-b border-dls-border bg-transparent">
      <div className="border-b border-dls-border px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex size-5 shrink-0 items-center justify-center rounded-full border border-gray-7/40 bg-gray-3/40 text-gray-11">
            <ListPlus size={12} />
          </div>
          <div className="text-sm font-medium leading-5 text-gray-12">
            {t("composer.queued_count", { count: items.length })}
          </div>
        </div>
      </div>

      <QueueActionsContext.Provider value={actions}>
        <QueuedDraftList items={items} sending={sending} sendingId={sendingId} requestState={requestState} onReorder={onReorder} />
      </QueueActionsContext.Provider>
    </div>
  );
}
