import { useCallback, useMemo, useRef, useState, type ReactNode } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { LockKeyhole, SquarePen, X } from "lucide-react"
import { useSearchParams } from "react-router"
import { cloudChatSchema } from "@openwork/types/den/remote-sessions"

import { buildDenAuthUrl, clearDenSession, createDenClient, denOriginComparisonKey, readDenSettings, selectDenActiveOrganization, type DenClient, type DenOrgSummary } from "@/app/lib/den"
import { exchangeHandoffAndSignIn } from "@/app/lib/den-handoff"
import { markDesktopSignInInitiated, readOrgSelectionPending } from "@/app/lib/den-sign-in-intent"
import { readSignInReturnTarget, recordSignInReturnTarget } from "@/app/lib/den-sign-in-return"
import { parseManualAuthInput } from "@/app/lib/manual-auth-input"
import { isDesktopRuntime } from "@/app/lib/runtime-env"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Sidebar, SidebarContent, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar } from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { OpenWorkMark } from "@/react-app/design-system/provider-icon"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import type { RemoteThreadStart } from "@/lib/remote-session-thread"
import { useDenAuth } from "@/react-app/kernel/den-auth-context"
import { usePlatform } from "@/react-app/kernel/platform"
import { ForcedSigninPage } from "../domains/cloud/forced-signin-page"
import { denWebBillingUrl, OpenWorkWebAccessGateScreen } from "../domains/cloud/openwork-web-access-gate"
import { useOrgFeatureState } from "../domains/cloud/use-org-feature"
import { CloudRunComputerPicker, type CloudRunComputerChoice } from "../domains/session/chat/cloud-run-control"
import { CloudTaskComposer } from "../domains/session/chat/cloud-task-composer"
import { useStartCloudRun } from "../domains/session/chat/use-start-cloud-run"
import { loadCloudChat } from "../domains/session/remote-threads/cloud-chat-open"
import { currentCloudChat, peekCloudChat, type CloudChatAddress } from "../domains/session/remote-threads/cloud-chat-snapshots"
import { RemoteSessionHeader, RemoteSessionSurface } from "../domains/session/remote-threads/remote-session-surface"
import { useFollowRemoteThread, useRemoteThreadStore } from "../domains/session/remote-threads/remote-thread-store"
import { useRemoteHelperScope } from "../domains/session/remote-threads/use-remote-helper-scope"
import { CloudChats } from "../domains/session/sidebar/cloud-chats"
import { useComposerStateStore } from "../domains/session/surface/composer-state-store"

const CLOUD_CHATS_PATH = "/cloud-chats"
const cloudChatsPath = /^\/cloud-chats\/?$/i

type BrowserLocation = { pathname: string; search: string }

export function cloudChatWebLocation(location: BrowserLocation): BrowserLocation | null {
  if (isDesktopRuntime()) return null
  if (cloudChatsPath.test(location.pathname)) return location
  if (!/^\/signin\/?$/i.test(location.pathname)) return null
  const grant = new URLSearchParams(location.search).get("grant")
  if (!grant) return null
  const target = readSignInReturnTarget()
  if (!target || target.routed) return null
  const [pathname, search = ""] = target.path.split("?", 2)
  if (!cloudChatsPath.test(pathname)) return null
  const params = new URLSearchParams(search)
  params.set("grant", grant)
  return { pathname: CLOUD_CHATS_PATH, search: `?${params}` }
}

function CloudChatNotice({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background px-6 text-foreground">
      <section className="flex w-full max-w-sm flex-col items-start gap-3">{children}</section>
    </main>
  )
}

function ChatLoading({ label = "Loading Cloud chats" }: { label?: string }) {
  return (
    <div role="status" className="flex w-full flex-col gap-3 py-5">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-4 w-1/2 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-3/4 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
    </div>
  )
}

function CloudChatSignIn() {
  const [code, setCode] = useState("")
  const settings = readDenSettings()
  const signInUrl = new URL(buildDenAuthUrl(settings.baseUrl, "sign-in"))
  const manual = signInUrl.searchParams.has("desktopAuth")
  const signIn = useMutation({
    mutationFn: async () => {
      const input = parseManualAuthInput(code)
      if (!input) throw new Error("Enter the sign-in code from your OpenWork server.")
      if (input.baseUrl && denOriginComparisonKey(input.baseUrl) !== denOriginComparisonKey(settings.baseUrl)) {
        throw new Error("This sign-in code belongs to a different OpenWork server.")
      }
      const result = await exchangeHandoffAndSignIn(input.grant, {
        baseUrl: settings.baseUrl,
        apiBaseUrl: settings.apiBaseUrl,
        desktopInitiated: true,
      })
      if (!result.ok) throw new Error(result.error)
    },
  })
  return (
    <CloudChatNotice>
      <h1 className="text-lg font-semibold">Sign in to Cloud chats</h1>
      <Button
        nativeButton={false}
        render={<a href={signInUrl.href} target={manual ? "_blank" : undefined} rel={manual ? "noreferrer" : undefined} />}
        onClick={() => {
          recordSignInReturnTarget({ path: `${CLOUD_CHATS_PATH}${window.location.search}` })
          markDesktopSignInInitiated()
        }}
      >
        Sign in to OpenWork
      </Button>
      <details className="w-full text-sm">
        <summary className="cursor-pointer text-muted-foreground">Use a sign-in code</summary>
        <form className="mt-3 flex flex-col items-start gap-2" onSubmit={(event) => {
          event.preventDefault()
          if (code.trim() && !signIn.isPending) signIn.mutate()
        }}>
          <Input type="password" aria-label="Sign-in code" value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" />
          <Button type="submit" size="sm" disabled={!code.trim() || signIn.isPending}>Sign in with code</Button>
          {signIn.error ? <p role="alert" className="text-muted-foreground">{signIn.error.message}</p> : null}
        </form>
      </details>
    </CloudChatNotice>
  )
}

function ChooseCloudChatOrganization({ client, signOut }: { client: DenClient; signOut: () => void }) {
  const { user } = useDenAuth()
  const settings = readDenSettings()
  const organizations = useQuery({
    queryKey: ["den", "cloud-chat-organizations", settings.baseUrl, user?.id],
    queryFn: () => client.listOrgs(),
    retry: false,
  })
  const select = useMutation({ mutationFn: (org: DenOrgSummary) => selectDenActiveOrganization(org, settings) })
  return (
    <CloudChatNotice>
      <h1 className="text-lg font-semibold">Choose your organization</h1>
      {organizations.isPending ? <ChatLoading /> : null}
      {organizations.isError ? <>
        <p role="alert" className="text-sm text-muted-foreground">Couldn’t load your organizations.</p>
        <Button onClick={() => void organizations.refetch()}>Retry</Button>
      </> : null}
      {organizations.data?.orgs.length === 0 ? <p className="text-sm text-muted-foreground">Ask an admin to invite you to an OpenWork organization.</p> : null}
      {organizations.data?.orgs.map((org) => (
        <Button key={org.id} variant="outline" onClick={() => select.mutate(org)} disabled={select.isPending}>{org.name || org.slug}</Button>
      ))}
      {select.isError ? <p role="alert" className="text-sm text-muted-foreground">Couldn’t switch organizations. Try again.</p> : null}
      <Button variant="ghost" onClick={signOut}>Sign out</Button>
    </CloudChatNotice>
  )
}

export function CloudChatWeb() {
  const auth = useDenAuth()
  const scope = useRemoteHelperScope()
  const [params] = useSearchParams()
  const [returningFromSignIn] = useState(() => params.has("grant"))
  const { baseUrl, apiBaseUrl, authToken, activeOrgId } = readDenSettings()
  const token = authToken?.trim()
  const client = useMemo(() => token ? createDenClient({ baseUrl, apiBaseUrl, token }) : null, [baseUrl, apiBaseUrl, token])
  const org = activeOrgId?.trim() || null
  const pendingOrganization = readOrgSelectionPending().pending
  if (auth.status === "checking") return <CloudChatNotice><ChatLoading /></CloudChatNotice>
  if (auth.status === "unavailable") return (
    <CloudChatNotice>
      <h1 className="text-lg font-semibold">Couldn’t verify your OpenWork sign-in</h1>
      <Button onClick={() => void auth.refresh()}>Retry</Button>
    </CloudChatNotice>
  )
  if (!auth.isSignedIn || !client) return returningFromSignIn
    ? <ForcedSigninPage developerMode={false} />
    : <CloudChatSignIn />

  const signOut = () => {
    void client.signOut().catch(() => undefined)
    clearDenSession()
    void auth.refresh()
  }
  if (!org || pendingOrganization) return <ChooseCloudChatOrganization client={client} signOut={signOut} />
  if (!scope || auth.verifiedIdentity?.organizationId !== org) return <CloudChatNotice><ChatLoading /></CloudChatNotice>
  return <CloudChatWebAccess key={scope} org={org} scope={scope} client={client} signOut={signOut} />
}

function CloudChatWebAccess({ org, scope, client, signOut }: { org: string; scope: string; client: DenClient; signOut: () => void }) {
  const platform = usePlatform()
  const settings = readDenSettings()
  const flag = useOrgFeatureState("cloudChats", { memberScope: scope })
  const access = useQuery({
    queryKey: ["den", "cloud-chat-web-access", scope],
    queryFn: () => client.getOpenWorkWebAccess(org),
    enabled: flag.resolved && flag.enabled,
    retry: false,
    refetchOnWindowFocus: "always",
  })
  if (flag.isLoading) return <CloudChatNotice><ChatLoading /></CloudChatNotice>
  if (!flag.resolved || !flag.enabled) return (
    <CloudChatNotice>
      <LockKeyhole className="size-4 text-muted-foreground" aria-hidden="true" />
      <h1 className="text-lg font-semibold">Cloud chats aren’t available</h1>
      <p className="text-sm text-muted-foreground">{flag.isError ? "Couldn’t check whether Cloud chats are enabled. Reload to try again." : "Ask an admin to enable Cloud chats for your organization."}</p>
      {flag.isError ? <Button onClick={() => window.location.reload()}>Retry</Button> : null}
      <Button variant="ghost" onClick={signOut}>Sign out</Button>
    </CloudChatNotice>
  )
  if (access.isPending) return <CloudChatNotice><ChatLoading /></CloudChatNotice>
  if (access.isError || !access.data?.hasAccess || !access.data.memberHasAccess) return (
    <OpenWorkWebAccessGateScreen
      state={access.isError ? "error" : access.data?.hasAccess ? "not_assigned" : "denied"}
      organizationName={settings.activeOrgName?.trim() ?? ""}
      onManageAccess={() => platform.openLink(denWebBillingUrl(settings.baseUrl))}
      onRetry={() => void access.refetch()}
      onSignOut={signOut}
    />
  )
  return (
    <SidebarProvider className="h-dvh min-h-0 overflow-hidden max-lg:fixed max-lg:inset-x-0 max-lg:top-[var(--chat-viewport-top,0px)] max-lg:h-[var(--chat-viewport-height,100dvh)]">
      <CloudChatLayout org={org} scope={scope} client={client} />
    </SidebarProvider>
  )
}

function NewWebChat({ org, scope, client, onOpen }: { org: string; scope: string; client: DenClient; onOpen: (key: string) => void }) {
  const draftKey = JSON.stringify(["new-cloud-chat", scope])
  const [draft, setDraft] = useState(() => useComposerStateStore.getState().sessions[draftKey]?.draft ?? "")
  const [computer, setComputer] = useState<CloudRunComputerChoice | null>(null)
  const [sending, setSending] = useState(false)
  const dock = useRef<HTMLDivElement>(null)
  const computers = useOrgFeatureState("computers", { memberScope: scope })
  const cloud = useStartCloudRun({ draftKey, onOpen: key => { if (dock.current?.isConnected) onOpen(key) } })
  return (
    <section aria-labelledby="cloud-new-task-title" className="h-full overflow-y-auto overscroll-contain">
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-4 sm:px-6">
        <div className="min-h-4 flex-1 lg:grow-[2]" aria-hidden="true" />
        <h1 id="cloud-new-task-title" className="px-2 text-center text-xl font-semibold tracking-tight text-foreground">What do you need done?</h1>
        <div className="min-h-5 flex-1 lg:grow-0" aria-hidden="true" />
        <div ref={dock} data-cloud-start-composer="">
          <CloudTaskComposer draft={draft} onDraftChange={setDraft} context={null} busy={sending}
            onRunTask={() => { throw new Error("This chat needs a Cloud connection.") }}
            cloudThread={{
              draftKey, running: false, stopping: false, onStop: () => {},
              computerControl: computers.resolved && computers.enabled ? <CloudRunComputerPicker client={client} org={org} scope={scope} selected={computer} busy={sending} onSelect={setComputer} /> : null,
              async send(turn) {
                if (computer && (!computers.resolved || !computers.enabled)) throw new Error("Couldn’t verify computer access. Try again.")
                setSending(true)
                try { await cloud.start({ ...turn, computerId: computer?.id ?? null }) }
                finally { setSending(false) }
              },
            }} />
        </div>
        <div className="hidden lg:block lg:grow-[3] lg:basis-0" aria-hidden="true" />
      </div>
    </section>
  )
}

type CloudChatLink = { kind: "verified"; title: string | null; credential: symbol } | { kind: "unavailable" } | { kind: "error" }

async function readCloudChatLink(client: DenClient, address: CloudChatAddress, credential: symbol, signal: AbortSignal): Promise<CloudChatLink> {
  const result = await loadCloudChat(client, address, signal)
  signal.throwIfAborted()
  if (result.kind === "page") return { kind: "verified", title: result.page.title, credential }
  if (result.kind === "error" && result.code === "cloud_unavailable" && !result.retryable) return { kind: "unavailable" }
  if (result.kind === "error" && result.retryable && result.code !== "invalid_cloud_read") throw new Error("Couldn’t refresh this chat.")
  return { kind: "error" }
}

function CloudChatLayout({ org, scope, client }: { org: string; scope: string; client: DenClient }) {
  const [params, setParams] = useSearchParams()
  const { isMobile, open, setOpenMobile } = useSidebar()
  const selected = params.get("chat")
  const parsed = cloudChatSchema.shape.sessionId.safeParse(selected)
  const sessionId = parsed.success ? parsed.data : null
  const threadKey = sessionId ? `cloud:${sessionId}` : null
  const address = sessionId ? { org, scope, sessionId } : null
  const credential = useMemo(() => Symbol(), [client])
  const chat = useQuery({
    queryKey: ["den", "cloud-chat-link", scope, sessionId],
    queryFn: ({ signal }) => address ? readCloudChatLink(client, address, credential, signal) : null,
    enabled: Boolean(address),
    gcTime: 0,
    staleTime: 0,
    initialData: (): CloudChatLink | undefined => {
      const snapshot = address && peekCloudChat(address)
      return snapshot ? { kind: "verified", title: snapshot.page.title, credential } : undefined
    },
    initialDataUpdatedAt: () => (address && peekCloudChat(address))?.at,
    retry: false,
  })
  const verifiedTitle = address && currentCloudChat(address) && chat.data?.kind === "verified" && chat.data.credential === credential
    ? chat.data.title?.trim() || "Cloud chat" : null
  const start = useMemo<RemoteThreadStart | null>(() => sessionId && threadKey && verifiedTitle ? {
    cloudChat: true, key: threadKey, target: "cloud", sessionId, title: verifiedTitle, ref: { sessionId },
    toolCallId: threadKey, prompt: null, computerId: null, workspaceId: null,
  } : null, [sessionId, threadKey, verifiedTitle])
  useFollowRemoteThread(start, null, null)
  const hasEntry = useRemoteThreadStore(state => {
    const entry = threadKey ? state.threads[threadKey] : null
    return Boolean(entry?.start.cloudChat && entry.organizationId === org)
  })
  const opened = start && hasEntry ? start.key : null
  const newChat = useCallback(() => {
    setOpenMobile(false)
    if (selected !== null) setParams({})
  }, [selected, setOpenMobile, setParams])
  const openChat = useCallback((key: string) => {
    if (!key.startsWith("cloud:")) return
    const id = cloudChatSchema.shape.sessionId.safeParse(key.slice("cloud:".length))
    if (!id.success) return
    setOpenMobile(false)
    if (selected !== id.data) setParams({ chat: id.data })
  }, [selected, setOpenMobile, setParams])
  const navigation = useMemo(() => ({ scope, verifiedCloudChat: start, openParent: newChat }), [scope, start, newChat])
  const unavailable = !sessionId || chat.data?.kind === "unavailable"
  const paused = chat.fetchStatus === "paused"
  const failed = chat.isError || chat.data?.kind === "error" || paused
  const retry = () => void chat.refetch()

  return (
    <>
      <Sidebar className="h-dvh">
        <SidebarHeader className="mt-0 shrink-0 gap-2 pt-2">
          <div className="flex h-8 items-center gap-2 px-2.5 text-sm font-semibold max-lg:h-11">
            <OpenWorkMark className="shrink-0" />
            <span className="flex-1 truncate">OpenWork</span>
            {isMobile ? <Button variant="ghost" size="icon-sm" aria-label="Close chats" className="size-11" onClick={() => setOpenMobile(false)}><X strokeWidth={1.5} /></Button> : null}
          </div>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton type="button" className="max-lg:h-11" isActive={selected === null} aria-current={selected === null ? "page" : undefined} onClick={newChat}>
                <SquarePen strokeWidth={1.5} aria-hidden="true" />
                <span>New chat</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>
        <SidebarContent>
          <nav aria-label="Chat history" className="pb-2">
            <CloudChats standalone activeId={threadKey ? remoteSessionRouteId(threadKey) : null} onOpen={openChat} />
          </nav>
        </SidebarContent>
      </Sidebar>
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden pt-[env(safe-area-inset-top)]">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 sm:px-4">
          <SidebarTrigger aria-label="Toggle Cloud chats sidebar" className="shrink-0" />
          {opened ? <RemoteSessionHeader key={opened} threadKey={opened} navigation={navigation} />
            : selected === null ? <span className="min-w-0 flex-1 truncate text-sm font-medium">New chat</span>
              : unavailable || failed ? <h1 className="min-w-0 flex-1 truncate text-sm font-medium">Cloud chat</h1>
                : <Skeleton className="h-4 w-40 max-w-1/2 motion-reduce:animate-none" />}
          {selected !== null && (isMobile || !open) ? (
            <Button variant="ghost" size="icon-sm" className="ms-auto shrink-0 max-lg:size-11" aria-label="New chat" onClick={newChat}>
              <SquarePen strokeWidth={1.5} aria-hidden="true" />
            </Button>
          ) : null}
        </header>
        <div className="flex min-h-0 flex-1 flex-col">
          {selected === null ? <NewWebChat org={org} scope={scope} client={client} onOpen={openChat} />
            : opened ? <>
              {failed ? <div className="shrink-0 border-b border-border px-3 sm:px-6">
                <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 py-1">
                  <p role="status" className="text-xs text-muted-foreground">Couldn’t refresh this chat. Last verified at {new Date(chat.dataUpdatedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}.</p>
                  <Button size="sm" variant="ghost" disabled={paused || chat.isFetching} onClick={retry}>Retry</Button>
                </div>
              </div> : null}
              <div className="min-h-0 flex-1"><RemoteSessionSurface key={opened} threadKey={opened} navigation={navigation} /></div>
            </> : (
            <div className="mx-auto w-full max-w-3xl overflow-y-auto px-3 py-8 sm:px-6">
              {unavailable ? (
                <div className="flex flex-col items-start gap-3">
                  <p role="status" className="text-sm text-muted-foreground">This chat isn’t available.</p>
                  <Button size="sm" variant="outline" onClick={newChat}>Start a new chat</Button>
                </div>
              ) : failed ? (
                <div className="flex flex-col items-start gap-3">
                  <p role="alert" className="text-sm text-muted-foreground">{paused ? "You’re offline. Reconnect to open this chat." : "Couldn’t open this chat."}</p>
                  <Button size="sm" variant="outline" disabled={paused || chat.isFetching} onClick={retry}>Retry</Button>
                </div>
              ) : <ChatLoading label="Opening chat" />}
            </div>
          )}
        </div>
      </SidebarInset>
    </>
  )
}
