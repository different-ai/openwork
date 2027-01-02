/** @jsxImportSource react */
import { useEffect, useMemo, useState } from "react";
import { ClockIcon, SearchIcon, TypeIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandDialogTitle,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandHeader,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  CommandShortcut,
} from "@/components/ui/command";
import { formatRelativeTime } from "@/app/utils";
import {
  dedupeSearchableSessions,
  rankSearchableSessions,
  type SearchableSession,
} from "@/react-app/domains/session/search/session-search";
import { currentLocale } from "@/i18n";

const RECENT_LIMIT = 15;
const RESULT_LIMIT = 50;

type ResultItem = {
  id: string;
  kind: "recent" | "title";
  session: SearchableSession;
};

type ResultGroup = {
  value: string;
  items: ResultItem[];
};

export type SessionSearchDialogProps = {
  open: boolean;
  onClose: () => void;
  sessions: SearchableSession[];
  onOpenSession: (workspaceId: string, sessionId: string) => void;
  onLoadMore?: () => void;
  loading?: boolean;
};

export function SessionSearchDialog(props: SessionSearchDialogProps) {
  const [query, setQuery] = useState("");
  const sessions = useMemo(() => dedupeSearchableSessions(props.sessions), [props.sessions]);

  useEffect(() => {
    if (!props.open) {
      setQuery("");
    }
  }, [props.open]);

  const trimmedQuery = query.trim();

  const groups = useMemo<ResultGroup[]>(() => {
    if (!trimmedQuery) {
      const recent = rankSearchableSessions(sessions, "", RECENT_LIMIT).map((session) => ({
        id: `recent:${session.workspaceId}:${session.sessionId}`,
        kind: "recent" as const,
        session,
      }));
      return recent.length > 0 ? [{ value: "Recent sessions", items: recent }] : [];
    }

    const titleItems = rankSearchableSessions(sessions, trimmedQuery, RESULT_LIMIT).map((session) => ({
      id: `title:${session.workspaceId}:${session.sessionId}`,
      kind: "title" as const,
      session,
    }));
    return titleItems.length > 0 ? [{ value: "Sessions", items: titleItems }] : [];
  }, [sessions, trimmedQuery]);

  const resultCount = useMemo(
    () => groups.reduce((sum, group) => sum + group.items.length, 0),
    [groups],
  );

  const searching = Boolean(trimmedQuery);
  const emptyText = props.loading
    ? "Loading sessions…"
    : props.onLoadMore
      ? "No matches in loaded sessions."
      : searching ? "No session titles match your search." : "No sessions yet.";
  const statusText = trimmedQuery
    ? `${resultCount.toLocaleString(currentLocale())} ${resultCount === 1 ? "result" : "results"}`
    : "Recent sessions";

  return (
    <CommandDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <CommandDialogPopup>
        <CommandDialogTitle>
          <PublicPart path="search.heading" value={{ label: "Search sessions" }}>
            {({ label }) => label}
          </PublicPart>
        </CommandDialogTitle>
        <Command
          items={groups}
          filter={null}
          value={query}
          onValueChange={setQuery}
        >
          <CommandHeader>
            <PublicPart path="search.input" value={{ placeholder: "Search session titles…", Icon: SearchIcon }}>
              {({ placeholder, Icon }) => <CommandInput className="w-full" placeholder={placeholder} startAddon={<Icon />} />}
            </PublicPart>
          </CommandHeader>
          <CommandPanel>
            <CommandEmpty>
              <PublicPart path="search.empty" value={{ label: emptyText, searching, loading: Boolean(props.loading), hasMore: Boolean(props.onLoadMore) }}>
                {({ label }) => label}
              </PublicPart>
            </CommandEmpty>
            <CommandList>
              {(group: ResultGroup) => (
                <CommandGroup key={group.value} items={group.items}>
                  <CommandGroupLabel className="flex items-center gap-1.5">
                    <PublicPart path="search.group.heading" value={{ label: group.value, searching }}>
                      {({ label }) => label}
                    </PublicPart>
                    <PublicPart path="search.group.count" value={{ count: group.items.length, searching }}>
                      {({ count }) => (
                        <span className="font-normal text-muted-foreground/72 tabular-nums">
                          {count.toLocaleString()}
                        </span>
                      )}
                    </PublicPart>
                  </CommandGroupLabel>
                  <CommandCollection>
                    {(item: ResultItem) => (
                      <CommandItem
                        key={item.id}
                        value={item.id}
                        onClick={() => {
                          props.onClose();
                          props.onOpenSession(item.session.workspaceId, item.session.sessionId);
                        }}
                      >
                        <PublicPart path="search.result.symbol" value={{ kind: item.kind, Icon: item.kind === "title" ? TypeIcon : ClockIcon }}>
                          {({ Icon }) => (
                            <span className="mr-2 shrink-0">
                              <Icon className="size-4 text-muted-foreground" />
                            </span>
                          )}
                        </PublicPart>
                        <div className="min-w-0 flex-1">
                          <PublicPart path="search.result.name" value={{ kind: item.kind }}>
                            <span className="block truncate font-medium">{item.session.title}</span>
                          </PublicPart>
                          <PublicPart path="search.result.workspace" value={{ kind: item.kind }}>
                            <div className="truncate text-muted-foreground text-xs">
                              {item.session.workspaceTitle}
                            </div>
                          </PublicPart>
                        </div>
                        {item.session.updatedAt > 0 ? (
                          <PublicPart path="search.result.updated" value={{ kind: item.kind }}>
                            <CommandShortcut className="ps-3">
                              {formatRelativeTime(item.session.updatedAt)}
                            </CommandShortcut>
                          </PublicPart>
                        ) : null}
                      </CommandItem>
                    )}
                  </CommandCollection>
                </CommandGroup>
              )}
            </CommandList>
          </CommandPanel>
          <CommandFooter>
            {props.onLoadMore ? (
              <PublicPart path="search.footer.more" value={{ label: "Search older chats", disabled: Boolean(props.loading) }}>
                {({ label, disabled }) => <Button type="button" size="xs" variant="ghost" disabled={disabled} onClick={props.onLoadMore}>{label}</Button>}
              </PublicPart>
            ) : (
              <PublicPart path="search.footer.status" value={{ label: statusText, searching, count: resultCount }}>
                {({ label }) => <span>{label}</span>}
              </PublicPart>
            )}
            <PublicPart path="search.footer.hint" value={{ label: "↑↓ to navigate · ↵ to open" }}>
              {({ label }) => <span>{label}</span>}
            </PublicPart>
          </CommandFooter>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  );
}
