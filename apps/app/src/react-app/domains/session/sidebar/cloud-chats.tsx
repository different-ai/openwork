import { useId, useMemo, useRef, useState } from "react"
import { type InfiniteData, type QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Archive, ChevronRight, Cloud, Lock, RefreshCw, Search, SquarePen, X } from "lucide-react"
import { z } from "zod"
import { SessionSearchDialog } from "../../../shell/session-search-dialog"
import { CloudChatRow, cloudRowKey } from "./cloud-chat-row"
import { usePinnedSessionIds, useSessionManagementStore } from "./session-management-store"
import { SessionDotMatrixLoader } from "./session-dot-matrix-loader"
import type { CloudChat } from "@openwork/types/den/remote-sessions"
import { cloudEngineFetchFor } from "@/react-app/kernel/cloud-engine"
import { DenApiError, isDenSessionSnapshotCurrent, readDenSettings, type DenClient } from "@/app/lib/den"
import { isOpenworkGatewayRuntime } from "@/app/lib/gateway-runtime"
import { unwrap } from "@/app/lib/opencode"
import type { OpenworkSessionHistory } from "@/app/lib/openwork-server"
import { createClientV2 } from "@/app/lib/opencode-v2-adapter"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { toast } from "@/components/ui/sonner"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import { t } from "@/i18n"
import { useCloudEngine } from "@/react-app/kernel/cloud-engine-registration"
import { RenameSessionModal } from "../modals/rename-session-modal"
import { useCloudChatAccess } from "../status/use-desktop-feature"
import { SidebarGlyphSlot, SIDEBAR_SECTION_LABEL } from "./sidebar-lanes"
import { warmCloudChat } from "../remote-threads/cloud-chat-open"
import { rememberRemoteHelperOrigin } from "../remote-threads/remote-helper-navigation"
import { updateCloudThreadTitle } from "../remote-threads/remote-thread-store"
import { useRemoteHelperScope } from "../remote-threads/use-remote-helper-scope"
import { snapshotKey } from "../sync/session-sync"

type Props = { activeId?: string | null; onOpen: (threadKey: string) => void; standalone?: boolean; searchDialog?: { open: boolean; close: () => void } }
type Directory = InfiniteData<Awaited<ReturnType<DenClient["listCloudChats"]>>, string>
type DirectoryClient = Pick<DenClient, "listCloudChats" | "createCloudChat"> & Partial<Pick<DenClient, "remoteSessionAction">>
const HOVER_WARM_MS = 80
const archivedPageSchema = z.object({
  data: z.array(z.object({ id: z.string(), parentID: z.string().nullish(), title: z.string().optional(),
    time: z.object({ updated: z.number().optional() }).optional() })),
  cursor: z.object({ next: z.string().nullish() }).nullish(),
})
type CloudRow = CloudChat & { updatedAt?: number }
type ArchivedPage = { chats: CloudRow[]; nextCursor: string | null }
type ChatEdit = { kind: "rename"; chat: CloudChat; title: string } | { kind: "archive"; chat: CloudChat; archived: boolean }
type CloudEngine = NonNullable<ReturnType<typeof useCloudEngine>>
type CloudSidebarAddress = { org: string; scope: string; baseUrl?: string }
const cloudDirectoryKey = ({ org, scope }: CloudSidebarAddress) => ["den", "cloud-chats", org, scope]
const cloudEngineSidebarKey = ({ org, scope, baseUrl }: CloudSidebarAddress) => ["cloud-engine", "sidebar", org, scope, baseUrl]
export const cloudArchiveKey = (scope: string, baseUrl: string, sessionId: string) => ["cloud-chat-archive", scope, baseUrl, sessionId]
const archiveTimeSchema = z.object({ archived: z.number().nullish(), updated: z.number().optional() })
const archiveSessionSchema = z.object({ data: z.object({ id: z.string(), time: archiveTimeSchema }) })

function cloudArchiveRequest(baseUrl: string, sessionId: string) {
  const fetch = cloudEngineFetchFor(baseUrl)
  if (!fetch) throw new Error(t("session.cloud_engine_is_not_connected"))
  return { fetch, url: `${baseUrl}/api/session/${encodeURIComponent(sessionId)}` }
}

export async function readCloudChatArchived(baseUrl: string, sessionId: string, signal?: AbortSignal) {
  const { fetch, url } = cloudArchiveRequest(baseUrl, sessionId)
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(t("session.couldnt_check_whether_the_chat_is_archived"))
  const { data } = archiveSessionSchema.parse(await response.json())
  if (data.id !== sessionId) throw new Error(t("session.couldnt_verify_the_chat"))
  return (data.time.archived ?? 0) > 0
}

export async function writeCloudChatArchived(baseUrl: string, sessionId: string, archived: boolean) {
  const { fetch, url } = cloudArchiveRequest(baseUrl, sessionId)
  const response = await fetch(new Request(url, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ archived }),
  }))
  await response.body?.cancel()
  if (!response.ok) throw new Error(t("session.couldnt_change_the_chats_archive_state"))
}

async function listArchivedChats(baseUrl: string, cursor: string, signal: AbortSignal): Promise<ArchivedPage> {
  const fetch = cloudEngineFetchFor(baseUrl)
  if (!fetch) throw new Error(t("session.cloud_engine_is_not_connected"))
  const url = new URL(`${baseUrl}/api/session`)
  url.search = new URLSearchParams(cursor ? { limit: "30", cursor } : { limit: "30", archived: "true", parentID: "null" }).toString()
  const response = await fetch(url.href, { signal })
  if (!response.ok) throw new Error(t("session.couldnt_load_archived_chats"))
  const page = archivedPageSchema.parse(await response.json())
  return {
    chats: page.data.filter(chat => !chat.parentID).map(chat => ({
      sessionId: chat.id, title: chat.title?.trim() || t("session.untitled_chat"), updatedAt: chat.time?.updated,
    })),
    nextCursor: page.cursor?.next || null,
  }
}

async function listActivity(client: ReturnType<typeof createClientV2>, pages: number, signal: AbortSignal) {
  const timestamps = new Map<string, number>()
  const seen = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < pages; page++) {
    const result = await client.listSessionsPage({ limit: 100, cursor }, { signal })
    for (const session of unwrap(result)) timestamps.set(session.id, session.time.updated)
    if (!result.nextCursor || seen.has(result.nextCursor)) break
    cursor = result.nextCursor
    seen.add(cursor)
  }
  return timestamps
}

function uniqueChats<Row extends CloudChat>(pages: readonly { chats: Row[] }[] | undefined): Row[] {
  const chats = new Map<string, Row>()
  for (const page of pages ?? []) for (const chat of page.chats) chats.set(chat.sessionId, chat)
  return [...chats.values()]
}

function updateDirectory<Row extends CloudChat>(directory: InfiniteData<{ chats: Row[]; nextCursor: string | null }, string> | undefined, sessionId: string, replace: (row: Row) => Row | null, prepend?: Row) {
  if (!directory) return prepend ? { pages: [{ chats: [prepend], nextCursor: null }], pageParams: [""] } : undefined
  return { ...directory, pages: directory.pages.map((page, index) => {
    const chats = page.chats.flatMap(row => row.sessionId === sessionId ? replace(row) ?? [] : row)
    return { ...page, chats: index === 0 && prepend ? [prepend, ...chats] : chats }
  }) }
}

export function applyCloudChatUpdate(queryClient: QueryClient, scope: string, engine: Pick<CloudEngine, "orgId" | "baseUrl" | "scope">, sessionId: string, info: Record<string, unknown>) {
  const address = { org: engine.orgId, scope, baseUrl: engine.baseUrl }
  const directoryKey = cloudDirectoryKey(address)
  const archivedKey = [...cloudEngineSidebarKey(address), "archived"]
  const time = archiveTimeSchema.safeParse(info.time).data
  const title = typeof info.title === "string" ? info.title.trim() : null
  const archived = time?.archived !== undefined ? (time.archived ?? 0) > 0 : undefined
  if (!title && archived === undefined) return
  if (title) updateCloudThreadTitle(scope, engine.orgId, sessionId, title)
  if (archived !== undefined) queryClient.setQueryData(cloudArchiveKey(scope, engine.baseUrl, sessionId), archived)
  queryClient.setQueryData<OpenworkSessionHistory>(snapshotKey(engine.scope, sessionId), current => current && {
    ...current, session: { ...current.session, ...(title ? { title } : {}),
      time: archived === undefined ? current.session.time : { ...current.session.time, archived: time?.archived ?? 0 },
    },
  })
  const active = queryClient.getQueryData<Directory>(directoryKey)
  const inactive = queryClient.getQueryData<InfiniteData<ArchivedPage, string>>(archivedKey)
  const activeRow = active?.pages.flatMap(page => page.chats).find(row => row.sessionId === sessionId)
  const archivedRow = inactive?.pages.flatMap(page => page.chats).find(row => row.sessionId === sessionId)
  const row = activeRow ?? archivedRow
  if (!row) return
  const chat = { sessionId, title: title || row.title }
  queryClient.setQueryData<Directory>(directoryKey, data => updateDirectory(data, sessionId,
    () => archived === true ? null : chat, archived === false && !activeRow ? chat : undefined))
  const archivedChat = { ...chat, updatedAt: time?.updated ?? archivedRow?.updatedAt }
  queryClient.setQueryData<InfiniteData<ArchivedPage, string>>(archivedKey, data => updateDirectory(data, sessionId,
    () => archived === false ? null : archivedChat, archived === true && !archivedRow ? archivedChat : undefined))
}

export function CloudChats(props: Props) {
  const scope = useRemoteHelperScope()
  const context = useCloudChatAccess(props.standalone || !isOpenworkGatewayRuntime() ? scope : null)
  const engine = useCloudEngine()
  if (!context.enabled || !scope || !context.organizationId || !context.client) return null
  return <CloudChatSection key={scope} {...props} scope={scope} org={context.organizationId} client={context.client}
    engine={engine?.orgId === context.organizationId ? engine : null} />
}

function accessDenied(error: unknown) {
  return error instanceof DenApiError && error.status === 403
}

export function CloudChatSection({ client, org, scope, engine = null, activeId, onOpen, standalone = false, searchDialog }: Props & {
  client: DirectoryClient; org: string; scope: string; engine?: ReturnType<typeof useCloudEngine>
}) {
  const [expanded, setExpanded] = useState(standalone || Boolean(activeId?.startsWith("remote:cloud:")))
  const [title, setTitle] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [rename, setRename] = useState<{ chat: CloudChat; title: string } | null>(null)
  const native = useMemo(() => engine && createClientV2(engine.baseUrl, undefined, { token: engine.token }), [engine])
  const searchInput = useRef<HTMLInputElement>(null)
  const hoverWarm = useRef<{ button: HTMLElement; timer: ReturnType<typeof setTimeout> } | null>(null)
  const session = typeof client.remoteSessionAction === "function" ? readDenSettings() : null
  const contentId = useId()
  const searchId = useId()
  const queryClient = useQueryClient()
  const address = { org, scope, baseUrl: engine?.baseUrl }
  const queryKey = cloudDirectoryKey(address)
  const mutationKey = [...queryKey, "create"]
  const editKey = [...queryKey, "edit"]
  const engineKey = cloudEngineSidebarKey(address)
  const archivedKey = [...engineKey, "archived"]
  const activityKey = [...engineKey, "activity"]
  const pins = usePinnedSessionIds()
  const list = useInfiniteQuery({
    queryKey, enabled: expanded || searchDialog?.open === true, gcTime: 0, initialPageParam: "",
    queryFn: ({ pageParam, signal }) => client.listCloudChats(org, pageParam || undefined, signal),
    getNextPageParam: (page, _, __, cursors) => page.nextCursor && !cursors.includes(page.nextCursor) ? page.nextCursor : undefined,
    retry: (attempt, error) => attempt === 0 && error instanceof DenApiError && [502, 503, 504].includes(error.status),
  })
  const pages = list.data?.pages.length ?? 0
  const canReadEngine = Boolean(engine && list.isSuccess && (expanded || searchDialog?.open))
  const archived = useInfiniteQuery({
    queryKey: archivedKey, enabled: canReadEngine, gcTime: 0, initialPageParam: "", retry: false,
    queryFn: ({ pageParam, signal }) => {
      if (!engine) throw new Error(t("session.cloud_engine_is_not_connected"))
      return listArchivedChats(engine.baseUrl, pageParam, signal)
    },
    getNextPageParam: (page, _, __, cursors) => page.nextCursor && !cursors.includes(page.nextCursor) ? page.nextCursor : undefined,
  })
  const activity = useQuery({
    queryKey: [...activityKey, pages], enabled: canReadEngine && pages > 0, gcTime: 0, retry: false,
    queryFn: ({ signal }) => {
      if (!native) throw new Error(t("session.cloud_engine_is_not_connected"))
      return listActivity(native, pages, signal)
    },
  })
  const edit = useMutation({
    mutationKey: editKey,
    mutationFn: async (change: ChatEdit) => {
      if (!native || !engine) throw new Error(t("session.cloud_engine_is_not_connected"))
      const sessionID = change.chat.sessionId
      if (change.kind === "rename") {
        const saved = unwrap(await native.session.update({ sessionID, title: change.title }))
        return { title: saved.title, time: { updated: saved.time.updated } }
      }
      await writeCloudChatArchived(engine.baseUrl, sessionID, change.archived)
      const updated = Date.now()
      return { time: { updated, archived: change.archived ? updated : 0 } }
    },
    retry: false,
    onSuccess: async (saved, change) => {
      if (!engine || (session && !isDenSessionSnapshotCurrent(session))) return
      await Promise.all([queryClient.cancelQueries({ queryKey, exact: true }), queryClient.cancelQueries({ queryKey: archivedKey })])
      if (session && !isDenSessionSnapshotCurrent(session)) return
      applyCloudChatUpdate(queryClient, scope, engine, change.chat.sessionId, saved)
      if (change.kind === "rename") setRename(null)
      void queryClient.invalidateQueries({ queryKey, exact: true })
      void queryClient.invalidateQueries({ queryKey: engineKey })
    },
    onError: (_, change) => toast.error(change.kind === "rename" ? t("session.couldnt_rename_session_try_again")
      : t(change.archived ? "session_management.archive_failed" : "session_management.unarchive_failed")),
  })
  const submitEdit = (change: ChatEdit) => {
    if (!native || queryClient.isMutating({ mutationKey: editKey, exact: true })) return
    edit.mutate(change)
  }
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
      void queryClient.invalidateQueries({ queryKey, exact: true })
      void queryClient.invalidateQueries({ queryKey: activityKey })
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
  const displayedTitle = (chat: CloudChat) => edit.isPending && edit.variables.kind === "rename" && edit.variables.chat.sessionId === chat.sessionId
    ? edit.variables.title : chat.title.trim() || t("session.untitled_chat")
  const rows = uniqueChats(list.data?.pages).map(chat => ({ ...chat, title: displayedTitle(chat), updatedAt: activity.data?.get(chat.sessionId) }))
  const archivedRows = uniqueChats(archived.data?.pages).map(chat => ({ ...chat, title: displayedTitle(chat) }))
  const terms = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const searching = terms.length > 0
  const matches = rows.filter(chat => terms.every(term => chat.title.toLocaleLowerCase().includes(term)))
  const empty = list.isSuccess && !rows.length && !list.hasNextPage && !archivedRows.length && (!engine || !archived.isPending)
  const loading = list.isPending && !list.isPaused
  const showSearch = !searchDialog && (loading || rows.length > 0 || list.hasNextPage || Boolean(search))
  const pinned = (chat: CloudChat) => pins.has(cloudRowKey(scope, chat.sessionId))
  const ordered = pins.size ? [...matches.filter(pinned), ...matches.filter(chat => !pinned(chat))] : matches
  const pagingLabel = searching ? t("common.search_older_chats") : t("session.show_older_chats")
  const refresh = () => {
    void list.refetch()
    if (engine) void queryClient.invalidateQueries({ queryKey: engineKey })
  }
  const renderRow = (chat: CloudRow, isArchived: boolean) => <CloudChatRow key={chat.sessionId} chat={chat} org={org} scope={scope}
    selected={activeId === remoteSessionRouteId(`cloud:${chat.sessionId}`)} pinned={pinned(chat)} standalone={standalone}
    updatedAt={chat.updatedAt} archived={isArchived}
    onRename={native ? () => { if (!edit.isPending) setRename({ chat, title: chat.title }) } : undefined}
    onArchive={native ? () => submitEdit({ kind: "archive", chat, archived: !isArchived }) : undefined}
    warm={warm} queueWarm={queueHoverWarm} cancelWarm={cancelHoverWarm} onOpen={open} />
  const renameTitle = rename?.title.trim() ?? ""

  return (
    <SidebarGroup data-cloud-chats="" className="pb-0 pt-3">
      {native && rename && !locked ? <RenameSessionModal open title={rename.title} busy={edit.isPending}
        canSave={!edit.isPending && Boolean(renameTitle) && renameTitle !== rename.chat.title}
        onClose={() => { if (!edit.isPending) setRename(null) }}
        onTitleChange={title => setRename(previous => previous && { ...previous, title })}
        onSave={() => { if (renameTitle && renameTitle !== rename.chat.title) submitEdit({ kind: "rename", chat: rename.chat, title: renameTitle }) }} /> : null}
      {searchDialog?.open && <SessionSearchDialog open onClose={searchDialog.close}
        sessions={locked ? [] : rows.map(chat => ({ workspaceId: scope, sessionId: chat.sessionId, title: chat.title, workspaceTitle: t("common.cloud_chats"), updatedAt: chat.updatedAt ?? 0 }))}
        onOpenSession={(_, id) => {
          const chat = rows.find(row => row.sessionId === id)
          if (!locked && chat) { setExpanded(true); warm(id); open(chat) }
        }}
        onLoadMore={!locked && list.hasNextPage ? () => void list.fetchNextPage() : undefined} loading={list.isFetching} />}
      <div className="flex min-w-0 items-center gap-1">
        <SidebarMenuButton
          type="button"
          aria-label={t("common.cloud_chats")}
          aria-expanded={expanded}
          aria-controls={contentId}
          className="h-8 min-w-0 flex-1 gap-2 pe-1 text-sidebar-foreground/70 pointer-coarse:min-h-11"
          onClick={() => { cancelHoverWarm(); setExpanded(value => !value) }}
        >
          {expanded && loading ? <SessionDotMatrixLoader label={t("session.loading_chats")} /> : <Cloud aria-hidden="true" strokeWidth={1.5} className="text-muted-foreground" />}
          <span className="min-w-0 flex-1 truncate">{t("common.cloud_chats")}</span>
          <ChevronRight aria-hidden="true" strokeWidth={1.5} className={expanded ? "rotate-90 text-muted-foreground" : "rtl:rotate-180 text-muted-foreground"} />
        </SidebarMenuButton>
        {expanded && !locked ? <>
          {!showSearch && <Button type="button" variant="ghost" size="icon-xs" className="rounded-md text-muted-foreground hover:bg-sidebar-accent pointer-coarse:size-10" aria-label={t("session.refresh_cloud_chats")} title={t("session.refresh_cloud_chats")} disabled={list.isFetching} onClick={refresh}><RefreshCw aria-hidden="true" strokeWidth={1.5} /></Button>}
          <Button type="button" variant="ghost" size="icon-sm" className="rounded-md text-muted-foreground hover:bg-sidebar-accent pointer-coarse:size-10" aria-label={t("session.new_cloud_chat")} title={t("session.new_cloud_chat")} disabled={create.isPending} onClick={() => setTitle(value => value ?? "")}><SquarePen aria-hidden="true" strokeWidth={1.5} /></Button>
        </> : null}
      </div>
      <SidebarGroupContent id={contentId} hidden={!expanded}>
        {expanded && locked ? (
          <p role="alert" className="flex gap-2 px-2.5 py-2 text-sm text-muted-foreground">
            <Lock aria-hidden="true" strokeWidth={1.5} className="mt-0.5 size-4 shrink-0" />{t("session.ask_an_admin_for_openwork_web_access")}
          </p>
        ) : expanded ? <>
          {title !== null ? <form aria-label={t("session.new_cloud_chat")} className="flex flex-col gap-2 px-1 py-2" onSubmit={event => {
            event.preventDefault()
            if (!title.trim() || queryClient.isMutating({ mutationKey, exact: true })) return
            const previous = create.isError ? create.variables : undefined
            const intent = previous?.title === title.trim() ? previous : { title: title.trim(), sessionId: `ses_${crypto.randomUUID().replaceAll("-", "")}` }
            create.mutate(intent, { onSuccess: onCreated })
          }}>
            <Input autoFocus aria-label={t("session.cloud_chat_name")} placeholder={t("session.chat_name")} value={title} maxLength={120} disabled={create.isPending} onChange={event => setTitle(event.target.value)} />
            <div className="flex flex-wrap justify-end gap-1">
              <Button type="button" variant="ghost" size="sm" disabled={create.isPending} onClick={() => { create.reset(); setTitle(null) }}>{t("common.cancel")}</Button>
              <Button type="submit" size="sm" disabled={create.isPending || !title.trim()}>{create.isPending ? t("common.opening") : create.isError ? t("common.retry") : t("extensions.add_create")}</Button>
            </div>
          </form> : null}
          {showSearch ? (
            <div role="search" aria-label={t("common.cloud_chats")} className="px-1 pb-2 pt-1">
              <InputGroup className="h-10 rounded-md shadow-none">
                <InputGroupAddon tabIndex={-1} aria-hidden="true" className="ps-2.5"><Search strokeWidth={1.5} /></InputGroupAddon>
                <InputGroupInput
                  ref={searchInput}
                  type="search"
                  aria-label={t("session.search_chats")}
                  aria-controls={searchId}
                  placeholder={t("session.search_chats")}
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  className="min-w-0 before:shadow-none [&::-webkit-search-cancel-button]:hidden"
                />
                {search ? <InputGroupAddon align="inline-end" tabIndex={-1} className="pe-2">
                  <InputGroupButton size="icon-xs" aria-label={t("agents.permissions_search_clear")} title={t("agents.permissions_search_clear")} onClick={() => { setSearch(""); searchInput.current?.focus() }}>
                    <X aria-hidden="true" strokeWidth={1.5} />
                  </InputGroupButton>
                </InputGroupAddon> : <InputGroupAddon align="inline-end" tabIndex={-1} className="pe-2">
                  <InputGroupButton size="icon-xs" aria-label={t("session.refresh_cloud_chats")} title={t("session.refresh_cloud_chats")} disabled={list.isFetching} onClick={refresh}>
                    <RefreshCw aria-hidden="true" strokeWidth={1.5} />
                  </InputGroupButton>
                </InputGroupAddon>}
              </InputGroup>
            </div>
          ) : null}
          {error ? <p role="alert" className="px-2.5 py-2 text-sm text-muted-foreground">{error instanceof DenApiError ? error.message : create.isError ? t("session.couldnt_confirm_the_new_chat_retry_to") : t("session.couldnt_load_cloud_chats_refresh_to_try")}</p> : null}
          {list.isPaused && !list.data ? <p role="status" className="px-2.5 py-2 text-sm text-muted-foreground">{t("session.youre_offline_reconnect_to_load_your_chats")}</p> : null}
          {empty && !error && title === null ? (
            <div className="px-2.5 py-2">
              <p role="status" className="text-sm text-muted-foreground">{t("session.no_cloud_chats_yet")}</p>
              <Button type="button" variant="link" size="sm" className="mt-1 px-0" onClick={() => setTitle("")}>{t("session.start_a_cloud_chat")}</Button>
            </div>
          ) : null}
          <SidebarMenu id={searchId} aria-label={loading ? t("session.loading_chats") : t("session.conversations")} aria-busy={loading || list.isFetchingNextPage}>
            {ordered.map(chat => renderRow(chat, false))}
            {list.hasNextPage ? <SidebarMenuItem>
              <SidebarMenuButton type="button" className="h-8 ps-8 text-[13px] text-muted-foreground pointer-coarse:min-h-11" disabled={list.isFetching || list.isPaused} onClick={() => void list.fetchNextPage()}>
                <span className="min-w-0 flex-1 truncate">{pagingLabel}</span>
                {list.isFetchingNextPage ? <SessionDotMatrixLoader label={t("session.loading_older_chats")} /> : null}
              </SidebarMenuButton>
            </SidebarMenuItem> : null}
          </SidebarMenu>
          {native && (archivedRows.length > 0 || archived.hasNextPage || archived.isError) ? (
            <Collapsible className="group/archived mt-4">
              <CollapsibleTrigger render={<SidebarMenuButton type="button" className="h-6 gap-2 pe-2 pointer-coarse:min-h-11" />}>
                <SidebarGlyphSlot><Archive className="size-3.5 text-muted-foreground" /></SidebarGlyphSlot>
                <span className={SIDEBAR_SECTION_LABEL}>{t("session_management.archived_label")}</span>
                <ChevronRight aria-hidden="true" className="ms-auto size-3.5 text-muted-foreground transition-transform duration-200 group-data-open/archived:rotate-90 rtl:rotate-180" />
              </CollapsibleTrigger>
              <CollapsibleContent>
                <SidebarMenu aria-label={t("session_management.archived_label")} aria-busy={archived.isFetchingNextPage}>
                  {archivedRows.map(chat => renderRow(chat, true))}
                  {archived.hasNextPage ? <SidebarMenuItem>
                    <SidebarMenuButton type="button" className="h-8 ps-8 text-[13px] text-muted-foreground pointer-coarse:min-h-11" disabled={archived.isFetching || archived.isPaused} onClick={() => void archived.fetchNextPage()}>
                      {t("session.show_older_archived_chats")}
                    </SidebarMenuButton>
                  </SidebarMenuItem> : null}
                </SidebarMenu>
                {archived.isError ? <p role="alert" className="px-2.5 py-2 text-sm text-muted-foreground">{t("session.couldnt_load_archived_chats_refresh_to_try")}</p> : null}
              </CollapsibleContent>
            </Collapsible>
          ) : null}
          {searching && !matches.length && !loading && !list.isPaused && !list.isError && !list.isFetchingNextPage ? (
            <p role="status" className="px-2.5 py-2 text-sm text-muted-foreground">
              {list.hasNextPage ? t("session.no_matches_in_loaded_chats") : t("session.no_matching_chats")}
            </p>
          ) : null}
        </> : null}
      </SidebarGroupContent>
    </SidebarGroup>
  )
}
