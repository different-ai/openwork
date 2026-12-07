import { useRef, useState } from "react";
import { Archive, Columns2, Plus, X } from "lucide-react";
import { getDisplaySessionTitle } from "@/app/lib/session-title";
import { Button } from "@/components/ui/button";
import { DotMatrixLoader } from "@/components/ui/dot-matrix-loader";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { sideChatStatus } from "../sidebar/parent-side-chats";

export type ParentSideChatRow = { id: string; title: string; draft?: boolean; discardDisabled?: boolean };
type Props = {
  chats: readonly ParentSideChatRow[];
  openIds: ReadonlySet<string>;
  statuses: Readonly<Record<string, string>>;
  createDisabledReason?: string;
  archiveGuardOpen?: boolean;
  onUse: () => void;
  onOpen: (chat: ParentSideChatRow, additionalPane?: boolean) => void;
  onCreate: (additionalPane?: boolean) => void;
  onArchive?: (id: string) => void;
  onDiscard?: (id: string) => void;
};

export function ParentSideChatMenu(props: Props) {
  if (props.chats.length > 0) return <CountedSideChats {...props} />;
  const label = t("session_management.start_side_chat");
  return <Tooltip>
    <TooltipTrigger render={<span className="hidden lg:inline-flex" tabIndex={props.createDisabledReason ? 0 : undefined} />}>
      <Button variant="ghost" size="icon-sm" className="rounded-xl text-gray-10 hover:bg-muted hover:text-foreground"
        aria-label={label} data-parent-side-chat-menu="empty" disabled={Boolean(props.createDisabledReason)} onClick={event => props.onCreate(event.altKey)}>
        <Columns2 size={16} strokeWidth={1.5} />
      </Button>
    </TooltipTrigger>
    <TooltipContent>{props.createDisabledReason ?? label}</TooltipContent>
  </Tooltip>;
}

function CountedSideChats({ chats, openIds, statuses, createDisabledReason, archiveGuardOpen, onUse, onOpen, onCreate, onArchive, onDiscard }: Props) {
  const [open, setOpen] = useState(false);
  const popupRef = useRef<HTMLDivElement>(null);
  if (archiveGuardOpen && open) setOpen(false);
  const tucked = chats.filter(chat => !openIds.has(chat.id));
  const waiting = tucked.filter(chat => sideChatStatus(statuses[chat.id]) === "waiting").length;
  const working = tucked.some(chat => sideChatStatus(statuses[chat.id]) === "working");
  const failed = tucked.some(chat => sideChatStatus(statuses[chat.id]) === "error");
  const hasOpen = chats.some(chat => openIds.has(chat.id));
  const count = chats.length;
  const countLabel = count === 1 ? t("session_management.one_side_chat") : t("session_management.side_chat_count", { count });
  const label = waiting === 1 ? t("session_management.side_chat_count_waiting", { chats: countLabel, count: waiting })
    : waiting > 1 ? t("session_management.side_chat_count_multiple_waiting", { chats: countLabel, count: waiting })
    : working ? t("session_management.side_chat_count_working", { chats: countLabel })
    : failed ? t("session_management.side_chat_count_error", { chats: countLabel }) : countLabel;
  const state = waiting ? "waiting" : working ? "working" : hasOpen ? "open" : "idle";
  return <Popover open={open && !archiveGuardOpen} onOpenChange={next => { setOpen(next); if (next) onUse(); }}>
    <Tooltip>
      <TooltipTrigger render={<PopoverTrigger render={
        <Button variant="ghost" size="sm" aria-label={label} data-parent-side-chat-menu={state}
          className={cn("h-8 shrink-0 gap-1.5 rounded-xl px-2 text-gray-10 hover:bg-muted hover:text-foreground",
            state === "open" && "bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary")} />
      } />}>
        <span className="relative inline-flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
          {state === "working" ? <DotMatrixLoader className="size-3.5" label={t("session_management.side_chat_status_working")} />
            : <Columns2 size={16} strokeWidth={1.5} />}
          {state === "waiting" ? <span className="absolute -end-0.5 -top-0.5 size-2 rounded-full bg-warning ring-2 ring-dls-surface" /> : null}
        </span>
        <span className="text-[12px] font-medium leading-none tabular-nums" aria-hidden="true">{count}</span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
    <PopoverContent side="bottom" align="end" sideOffset={6} collisionPadding={8}
      className="flex w-72 max-w-[min(var(--available-width),calc(100vw-1rem))] max-h-[min(var(--available-height),22rem)] flex-col gap-0 overflow-hidden rounded-[14px] bg-popover p-0 text-popover-foreground shadow-[var(--dls-shell-shadow)] ring-0 dark:ring-0 data-open:animate-none data-closed:animate-none"
      ref={popupRef} initialFocus={() => popupRef.current?.querySelector<HTMLElement>("[data-side-chat-row-select]") ?? true}
      onKeyDown={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-side-chat-row-select], [data-side-chat-new]:not(:disabled)"));
        if (!items.length) return;
        const target = event.target;
        const active = items.findIndex(item => item === target || (target instanceof Node && item.parentElement?.contains(target) && item.hasAttribute("data-side-chat-row-select")));
        const next = active < 0 ? (event.key === "ArrowDown" ? 0 : items.length - 1)
          : (active + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        items[next]?.focus();
      }}>
      <PopoverTitle className="px-3.5 pb-1 pt-2.5 text-[12px] font-medium text-muted-foreground">{t("session_management.side_chats_title")}</PopoverTitle>
      <div role="list" className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-1.5 pb-1.5">
        {chats.map(chat => {
          const status = sideChatStatus(statuses[chat.id]);
          const inSplit = openIds.has(chat.id);
          const title = chat.draft ? t("session_management.side_chat_draft") : getDisplaySessionTitle(chat.title);
          const attention = status === "waiting" ? t("session_management.side_chat_status_waiting")
            : status === "working" ? t("session_management.side_chat_status_working")
            : status === "error" ? t("session_management.side_chat_status_error") : undefined;
          const trailingAction = chat.draft ? onDiscard : onArchive;
          const actionLabel = chat.draft ? t("session_management.discard_side_chat_draft") : t("session_management.archive_named_side_chat", { title });
          return <div key={chat.id} role="listitem" data-side-chat-row={chat.id}
            className={cn("group/row flex h-9 items-center rounded-lg hover:bg-gray-3 focus-within:bg-gray-3", inSplit && "bg-gray-3/65")}>
            <Button variant="ghost" size="sm" data-side-chat-row-select aria-label={[title, attention, inSplit ? t("session_management.side_chat_status_open") : undefined].filter(Boolean).join(", ")}
              className="h-full min-w-0 flex-1 justify-start gap-2 rounded-lg px-2 text-left hover:bg-transparent" onClick={event => { setOpen(false); if (event.altKey) onOpen(chat, true); else onOpen(chat); }}>
              <span className="inline-flex size-4 shrink-0 items-center justify-center" aria-hidden="true">
                {status === "waiting" ? <span className="size-2 rounded-full bg-warning" /> : status === "working" ? <DotMatrixLoader className="size-3.5" label={t("session_management.side_chat_status_working")} />
                  : status === "error" ? <span className="size-1.5 rounded-full bg-destructive" /> : null}
              </span>
              <span className={cn("truncate text-[13px]", inSplit || status === "working" || status === "waiting" ? "font-medium text-gray-12" : "font-normal text-gray-11")}>{title}</span>
            </Button>
            <span className="relative mr-1 flex h-full w-9 shrink-0 items-center justify-center">
              {inSplit ? <span aria-hidden="true" className={cn("text-[11px] font-medium text-primary pointer-coarse:hidden", trailingAction && "group-hover/row:opacity-0 group-focus-within/row:opacity-0")}>{t("session_management.side_chat_status_open")}</span> : null}
              {trailingAction ? <Button variant="ghost" size="icon-xs" data-side-chat-row-action aria-label={actionLabel} title={actionLabel}
                disabled={chat.discardDisabled} className="absolute inset-y-0 right-0 my-auto text-muted-foreground opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100"
                onClick={() => {
                  if (!chat.draft && (status === "working" || status === "waiting")) setOpen(false);
                  trailingAction(chat.id);
                }}>
                {chat.draft ? <X className="size-3.5" strokeWidth={1.5} /> : <Archive className="size-3.5" strokeWidth={1.5} />}
              </Button> : null}
            </span>
          </div>;
        })}
      </div>
      <div className="shrink-0 border-t border-gray-3 p-1.5" title={createDisabledReason}>
        <Button variant="ghost" size="sm" data-side-chat-new disabled={Boolean(createDisabledReason)}
          className="h-8 w-full justify-start rounded-lg px-2 text-[13px] font-medium" onClick={event => { setOpen(false); onCreate(event.altKey); }}>
          <Plus size={16} strokeWidth={1.5} />{t("session_management.new_side_chat")}
        </Button>
      </div>
    </PopoverContent>
  </Popover>;
}
