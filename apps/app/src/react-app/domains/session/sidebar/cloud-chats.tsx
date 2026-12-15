import { useState } from "react"
import { type InfiniteData, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query"
import { ChevronRight, Cloud, Plus, RefreshCw } from "lucide-react"
import type { CloudChat } from "@openwork/types/den/remote-sessions"
import { DenApiError, type DenClient } from "@/app/lib/den"
import { isOpenworkGatewayRuntime } from "@/app/lib/gateway-runtime"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { SidebarGroup, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton } from "@/components/ui/sidebar"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import { useCloudChatAccess } from "../status/use-desktop-feature"
import { rememberRemoteHelperOrigin } from "../remote-threads/remote-helper-navigation"
import { useRemoteHelperScope } from "../remote-threads/use-remote-helper-scope"

type Props = { activeId?: string | null; onOpen: (threadKey: string) => void; standalone?: boolean }
type Directory = InfiniteData<Awaited<ReturnType<DenClient["listCloudChats"]>>, string>

export function CloudChats(props: Props) {
  const scope = useRemoteHelperScope()
  const context = useCloudChatAccess(props.standalone || !isOpenworkGatewayRuntime() ? scope : null)
  if (!context.enabled || !scope || !context.organizationId || !context.client) return null
  return <CloudChatSection key={scope} {...props} scope={scope} org={context.organizationId} client={context.client} />
}

function accessDenied(error: unknown) {
  return error instanceof DenApiError && error.status === 403
}

export function CloudChatSection({ client, org, scope, activeId, onOpen, standalone = false }: Props & {
  client: Pick<DenClient, "listCloudChats" | "createCloudChat">; org: string; scope: string
}) {
  const [expanded, setExpanded] = useState(standalone)
  const [title, setTitle] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const queryKey = ["den", "cloud-chats", org, scope]
  const mutationKey = [...queryKey, "create"]
  const list = useInfiniteQuery({
    queryKey, enabled: expanded, gcTime: 0, initialPageParam: "",
    queryFn: ({ pageParam, signal }) => client.listCloudChats(org, pageParam || undefined, signal),
    getNextPageParam: (page, _, __, cursors) => page.nextCursor && !cursors.includes(page.nextCursor) ? page.nextCursor : undefined,
    retry: (attempt, error) => attempt === 0 && error instanceof DenApiError && [502, 503, 504].includes(error.status),
  })
  const open = ({ sessionId, title }: CloudChat) => {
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
    open(chat)
  }
  const error = create.error ?? list.error
  const locked = accessDenied(create.error) || accessDenied(list.error)
  const rows = [...new Map(list.data?.pages.flatMap(page => page.chats.map(chat => [chat.sessionId, chat] as const))).values()]
  return (
    <SidebarGroup data-cloud-chats="" className="pb-0 pt-3">
      <div className="flex items-center gap-0.5 pe-1">
        <SidebarMenuButton type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Cloud className="size-4" /><span>Cloud chats</span>
          <ChevronRight className={expanded ? "size-3.5 rotate-90" : "size-3.5"} />
        </SidebarMenuButton>
        {expanded && !locked ? <>
          <Button variant="ghost" size="icon-xs" aria-label="Refresh Cloud chats" disabled={list.isFetching} onClick={() => void list.refetch()}><RefreshCw className="size-3.5" /></Button>
          <Button variant="ghost" size="icon-xs" aria-label="New Cloud chat" disabled={create.isPending} onClick={() => setTitle(title ?? "")}><Plus className="size-4" /></Button>
        </> : null}
      </div>
      {expanded ? <>
        {title !== null && !locked ? <form className="flex flex-col gap-1 px-2 py-1" onSubmit={event => {
          event.preventDefault()
          if (!title.trim() || queryClient.isMutating({ mutationKey, exact: true })) return
          const previous = create.isError ? create.variables : undefined
          const intent = previous?.title === title.trim() ? previous : { title: title.trim(), sessionId: `ses_${crypto.randomUUID().replaceAll("-", "")}` }
          create.mutate(intent, { onSuccess: onCreated })
        }}>
          <Input autoFocus aria-label="Cloud chat name" placeholder="Chat name" value={title} maxLength={120} disabled={create.isPending} onChange={event => setTitle(event.target.value)} />
          <div className="flex justify-end gap-1">
            <Button type="button" variant="ghost" size="xs" disabled={create.isPending} onClick={() => { create.reset(); setTitle(null) }}>Cancel</Button>
            <Button type="submit" size="xs" disabled={create.isPending || !title.trim()}>{create.isPending ? "Opening…" : create.isError ? "Retry" : "Create"}</Button>
          </div>
        </form> : null}
        {error ? <p role="alert" className="px-2.5 py-1 text-xs text-muted-foreground">{locked ? "Ask an admin for OpenWork Web access." : error instanceof DenApiError ? error.message : create.isError ? "Couldn’t confirm the new chat. Retry to open it." : "Couldn’t load Cloud chats. Try again."}</p> : null}
        {!locked && list.isPending ? <SidebarMenu aria-busy="true" aria-label="Loading chats"><SidebarMenuItem><SidebarMenuSkeleton className="ps-8" /></SidebarMenuItem></SidebarMenu> : null}
        {!error && !list.isPending && !rows.length && !list.hasNextPage && title === null ? <Button variant="ghost" size="sm" className="justify-start" onClick={() => setTitle("")}>Start a Cloud chat</Button> : null}
        {!locked ? <SidebarMenu>
          {rows.map(chat => {
            const selected = activeId === remoteSessionRouteId(`cloud:${chat.sessionId}`)
            return <SidebarMenuItem key={chat.sessionId}>
              <SidebarMenuButton type="button" isActive={selected} aria-current={selected ? "page" : undefined} className="ps-8" onClick={() => open(chat)}>
                <span className="truncate">{chat.title}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          })}
          {list.hasNextPage ? <SidebarMenuItem><SidebarMenuButton type="button" className="ps-8 text-muted-foreground" disabled={list.isFetching} onClick={() => void list.fetchNextPage()}>Show older chats</SidebarMenuButton></SidebarMenuItem> : null}
        </SidebarMenu> : null}
      </> : null}
    </SidebarGroup>
  )
}
