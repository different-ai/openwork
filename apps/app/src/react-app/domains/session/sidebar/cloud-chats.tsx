import { useId, useRef, useState } from "react"
import { type InfiniteData, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { ChevronRight, Cloud, Lock, RefreshCw, Search, SquarePen, X } from "lucide-react"
import { SessionSearchDialog } from "../../../shell/session-search-dialog"
import { CloudChatRow, cloudRowKey } from "./cloud-chat-row"
import { usePinnedSessionIds, useSessionManagementStore } from "./session-management-store"
import { SessionDotMatrixLoader } from "./session-dot-matrix-loader"
import type { CloudChat } from "@openwork/types/den/remote-sessions"
import { DenApiError, isDenSessionSnapshotCurrent, readDenSettings, type DenClient } from "@/app/lib/den"
import { isOpenworkGatewayRuntime } from "@/app/lib/gateway-runtime"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import { useCloudChatAccess } from "../status/use-desktop-feature"
import { warmCloudChat } from "../remote-threads/cloud-chat-open"
import { rememberRemoteHelperOrigin } from "../remote-threads/remote-helper-navigation"
import { useRemoteHelperScope } from "../remote-threads/use-remote-helper-scope"

type Props = { activeId?: string | null; onOpen: (threadKey: string) => void; standalone?: boolean; searchDialog?: { open: boolean; close: () => void } }
type Directory = InfiniteData<Awaited<ReturnType<DenClient["listCloudChats"]>>, string>
type DirectoryClient = Pick<DenClient, "listCloudChats" | "createCloudChat"> & Partial<Pick<DenClient, "remoteSessionAction">>
const HOVER_WARM_MS = 80

export function CloudChats(props: Props) {
  const scope = useRemoteHelperScope()
  const context = useCloudChatAccess(props.standalone || !isOpenworkGatewayRuntime() ? scope : null)
  if (!context.enabled || !scope || !context.organizationId || !context.client) return null
  return <CloudChatSection key={scope} {...props} scope={scope} org={context.organizationId} client={context.client} />
}

function accessDenied(error: unknown) {
  return error instanceof DenApiError && error.status === 403
}

export function CloudChatSection({ client, org, scope, activeId, onOpen, standalone = false, searchDialog }: Props & {
  client: DirectoryClient; org: string; scope: string
}) {
  const [expanded, setExpanded] = useState(standalone || Boolean(activeId?.startsWith("remote:cloud:")))
  const [title, setTitle] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const searchInput = useRef<HTMLInputElement>(null)
  const hoverWarm = useRef<{ button: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null)
  const session = typeof client.remoteSessionAction === "function" ? readDenSettings() : null
  const contentId = useId()
  const searchId = useId()
  const queryClient = useQueryClient()
  const queryKey = ["den", "cloud-chats", org, scope]
  const mutationKey = [...queryKey, "create"]
  const pins = usePinnedSessionIds()
  const list = useInfiniteQuery({
    queryKey, enabled: expanded || searchDialog?.open === true, gcTime: 0, initialPageParam: "",
    queryFn: ({ pageParam, signal }) => client.listCloudChats(org, pageParam || undefined, signal),
    getNextPageParam: (page, _, __, cursors) => page.nextCursor && !cursors.includes(page.nextCursor) ? page.nextCursor : undefined,
    retry: (attempt, error) => attempt === 0 && error instanceof DenApiError && [502, 503, 504].includes(error.status),
  })
  const open = ({ sessionId, title }: CloudChat) => {
    const store = useSessionManagementStore.getState()
    const row = cloudRowKey(scope, sessionId)
    if (store.unreadIds.includes(row)) store.clearUnread(row)
    const key = `cloud:${sessionId}`
    rememberRemoteHelperOrigin({
      start: { cloudChat: true, key, target: "cloud", sessionId, title, ref: { sessionId },
        toolCallId: key, prompt: null, computerId: null, workspaceId: null },
      owner: { sessionId: "", workspaceId: "" }, parentTitle: null,
    }, scope)
    onOpen(key)
  }
  const create = useMutation({
    mutationKey,
    mutationFn: (chat: CloudChat) => client.createCloudChat(org, chat),
    retry: false,
    onSuccess: chat => {
      if (!accessDenied(queryClient.getQueryState(queryKey)?.error)) {
        queryClient.setQueryData<Directory>(queryKey, directory => directory && {
          ...directory,
          pages: directory.pages.map((page, index) => {
            const chats = page.chats.filter(row => row.sessionId !== chat.sessionId)
            return { ...page, chats: index === 0 ? [chat, ...chats] : chats }
          }),
        })
      }
      void queryClient.invalidateQueries({ queryKey })
    },
  })
  const onCreated = (chat: CloudChat) => {
    setTitle(null)
    setSearch("")
    open(chat)
  }
  const error = create.error ?? list.error
  const locked = accessDenied(create.error) || accessDenied(list.error)
  const cancelHoverWarm = (button?: HTMLElement) => {
    const pending = hoverWarm.current
    if (!pending || (button && pending.button !== button)) return
    clearTimeout(pending.timer)
    hoverWarm.current = null
  }
  const warm = (sessionId: string) => {
    cancelHoverWarm()
    const action = client.remoteSessionAction
    if (locked || typeof action !== "function" || !session || !isDenSessionSnapshotCurrent(session)
      || accessDenied(queryClient.getQueryState(queryKey)?.error)) return
    warmCloudChat({ remoteSessionAction: action.bind(client) }, { org, scope, sessionId })
  }
  const queueHoverWarm = (button: HTMLElement, sessionId: string) => {
    cancelHoverWarm()
    if (!session) return
    const timer = setTimeout(() => {
      hoverWarm.current = null
      if (button.isConnected) warm(sessionId)
    }, HOVER_WARM_MS)
    hoverWarm.current = { button, timer }
  }
  const rows = [...new Map(list.data?.pages.flatMap(page => page.chats.map(chat => [chat.sessionId, chat] as const))).values()]
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const searching = terms.length > 0
  const matches = rows.flatMap(chat => {
    const title = chat.title.trim() || "Untitled chat"
    return terms.every(term => title.toLocaleLowerCase().includes(term)) ? [{ ...chat, title }] : []
  })
  const empty = list.isSuccess && !rows.length && !list.hasNextPage
  const loading = list.isPending && !list.isPaused
  const showSearch = !searchDialog && (loading || rows.length > 0 || list.hasNextPage || Boolean(search))
  const pinned = (chat: CloudChat) => pins.has(cloudRowKey(scope, chat.sessionId))
  const ordered = pins.size ? [...matches.filter(pinned), ...matches.filter(chat => !pinned(chat))] : matches
  const pagingLabel = searching ? "Search older chats" : "Show older chats"

  return (
    <SidebarGroup data-cloud-chats="" className="pb-0 pt-3">
      {searchDialog?.open && <SessionSearchDialog open onClose={searchDialog.close}
        sessions={locked ? [] : rows.map(chat => ({ workspaceId: scope, sessionId: chat.sessionId, title: chat.title || "Untitled chat", workspaceTitle: "Cloud chats", updatedAt: 0 }))}
        onOpenSession={(_, id) => {
          const chat = rows.find(row => row.sessionId === id)
          if (!locked && chat) { setExpanded(true); warm(id); open(chat) }
        }}
        onLoadMore={!locked && list.hasNextPage ? () => void list.fetchNextPage() : undefined} loading={list.isFetching} />}
      <div className="flex min-w-0 items-center gap-1">
        <SidebarMenuButton
          type="button"
          aria-label="Cloud chats"
          aria-expanded={expanded}
          aria-controls={contentId}
          className="h-8 min-w-0 flex-1 gap-2 pe-1 text-sidebar-foreground/70 pointer-coarse:min-h-11"
          onClick={() => { cancelHoverWarm(); setExpanded(value => !value) }}
        >
          {expanded && loading ? <SessionDotMatrixLoader label="Loading chats" /> : <Cloud aria-hidden="true" strokeWidth={1.5} className="text-muted-foreground" />}
          <span className="min-w-0 flex-1 truncate">Cloud chats</span>
          <ChevronRight aria-hidden="true" strokeWidth={1.5} className={expanded ? "rotate-90 text-muted-foreground" : "rtl:rotate-180 text-muted-foreground"} />
        </SidebarMenuButton>
        {expanded && !locked ? <>
          {!showSearch && <Button type="button" variant="ghost" size="icon-xs" className="rounded-md text-muted-foreground hover:bg-sidebar-accent pointer-coarse:size-10" aria-label="Refresh Cloud chats" title="Refresh Cloud chats" disabled={list.isFetching} onClick={() => void list.refetch()}><RefreshCw aria-hidden="true" strokeWidth={1.5} /></Button>}
          <Button type="button" variant="ghost" size="icon-sm" className="rounded-md text-muted-foreground hover:bg-sidebar-accent pointer-coarse:size-10" aria-label="New Cloud chat" title="New Cloud chat" disabled={create.isPending} onClick={() => setTitle(value => value ?? "")}><SquarePen aria-hidden="true" strokeWidth={1.5} /></Button>
        </> : null}
      </div>
      <SidebarGroupContent id={contentId} hidden={!expanded}>
        {expanded && locked ? (
          <p role="alert" className="flex gap-2 px-2.5 py-2 text-sm text-muted-foreground">
            <Lock aria-hidden="true" strokeWidth={1.5} className="mt-0.5 size-4 shrink-0" />Ask an admin for OpenWork Web access.
          </p>
        ) : expanded ? <>
          {title !== null ? <form aria-label="New Cloud chat" className="flex flex-col gap-2 px-1 py-2" onSubmit={event => {
            event.preventDefault()
            if (!title.trim() || queryClient.isMutating({ mutationKey, exact: true })) return
            const previous = create.isError ? create.variables : undefined
            const intent = previous?.title === title.trim() ? previous : { title: title.trim(), sessionId: `ses_${crypto.randomUUID().replaceAll("-", "")}` }
            create.mutate(intent, { onSuccess: onCreated })
          }}>
            <Input autoFocus aria-label="Cloud chat name" placeholder="Chat name" value={title} maxLength={120} disabled={create.isPending} onChange={event => setTitle(event.target.value)} />
            <div className="flex flex-wrap justify-end gap-1">
              <Button type="button" variant="ghost" size="sm" disabled={create.isPending} onClick={() => { create.reset(); setTitle(null) }}>Cancel</Button>
              <Button type="submit" size="sm" disabled={create.isPending || !title.trim()}>{create.isPending ? "Opening…" : create.isError ? "Retry" : "Create"}</Button>
            </div>
          </form> : null}
          {showSearch ? (
            <div role="search" aria-label="Cloud chats" className="px-1 pb-2 pt-1">
              <InputGroup className="h-10 rounded-md shadow-none">
                <InputGroupAddon tabIndex={-1} aria-hidden="true" className="ps-2.5"><Search strokeWidth={1.5} /></InputGroupAddon>
                <InputGroupInput
                  ref={searchInput}
                  type="search"
                  aria-label="Search chats"
                  aria-controls={searchId}
                  placeholder="Search chats"
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  className="min-w-0 before:shadow-none [&::-webkit-search-cancel-button]:hidden"
                />
                {search ? <InputGroupAddon align="inline-end" tabIndex={-1} className="pe-2">
                  <InputGroupButton size="icon-xs" aria-label="Clear search" title="Clear search" onClick={() => { setSearch(""); searchInput.current?.focus() }}>
                    <X aria-hidden="true" strokeWidth={1.5} />
                  </InputGroupButton>
                </InputGroupAddon> : <InputGroupAddon align="inline-end" tabIndex={-1} className="pe-2">
                  <InputGroupButton size="icon-xs" aria-label="Refresh Cloud chats" title="Refresh Cloud chats" disabled={list.isFetching} onClick={() => void list.refetch()}>
                    <RefreshCw aria-hidden="true" strokeWidth={1.5} />
                  </InputGroupButton>
                </InputGroupAddon>}
              </InputGroup>
            </div>
          ) : null}
          {error ? <p role="alert" className="px-2.5 py-2 text-sm text-muted-foreground">{error instanceof DenApiError ? error.message : create.isError ? "Couldn’t confirm the new chat. Retry to open it." : "Couldn’t load Cloud chats. Refresh to try again."}</p> : null}
          {list.isPaused && !list.data ? <p role="status" className="px-2.5 py-2 text-sm text-muted-foreground">You’re offline. Reconnect to load your chats.</p> : null}
          {empty && !error && title === null ? (
            <div className="px-2.5 py-2">
              <p role="status" className="text-sm text-muted-foreground">No Cloud chats yet.</p>
              <Button type="button" variant="link" size="sm" className="mt-1 px-0" onClick={() => setTitle("")}>Start a Cloud chat</Button>
            </div>
          ) : null}
          <SidebarMenu id={searchId} aria-label={loading ? "Loading chats" : "Conversations"} aria-busy={loading || list.isFetchingNextPage}>
            {ordered.map(chat => <CloudChatRow key={chat.sessionId} chat={chat} org={org} scope={scope}
              selected={activeId === remoteSessionRouteId(`cloud:${chat.sessionId}`)} pinned={pinned(chat)} standalone={standalone}
              warm={warm} queueWarm={queueHoverWarm} cancelWarm={cancelHoverWarm} onOpen={open} />)}
            {list.hasNextPage ? <SidebarMenuItem>
              <SidebarMenuButton type="button" className="h-8 ps-8 text-[13px] text-muted-foreground pointer-coarse:min-h-11" disabled={list.isFetching || list.isPaused} onClick={() => void list.fetchNextPage()}>
                <span className="min-w-0 flex-1 truncate">{pagingLabel}</span>
                {list.isFetchingNextPage ? <SessionDotMatrixLoader label="Loading older chats" /> : null}
              </SidebarMenuButton>
            </SidebarMenuItem> : null}
          </SidebarMenu>
          {searching && !matches.length && !loading && !list.isPaused && !list.isError && !list.isFetchingNextPage ? (
            <p role="status" className="px-2.5 py-2 text-sm text-muted-foreground">
              {list.hasNextPage ? "No matches in loaded chats." : "No matching chats."}
            </p>
          ) : null}
        </> : null}
      </SidebarGroupContent>
    </SidebarGroup>
  )
}
