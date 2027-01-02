import { useCallback, useId, useMemo, useRef, useState, type ReactNode } from "react"
import { ComputerHeaderProvider, SessionHeaderComputerSlot } from "../domains/session/surface/composer/session-computer-header"
import { useMutation, useQuery } from "@tanstack/react-query"
import { LockKeyhole, SquarePen } from "lucide-react"
import { Navigate, useSearchParams } from "react-router"
import { cloudChatSchema, memberSessionSchema } from "@openwork/types/den/remote-sessions"

import { buildDenAuthUrl, clearDenSession, createDenClient, DenApiError, denOriginComparisonKey, readDenSettings, selectDenActiveOrganization, type DenClient, type DenOrgSummary } from "@/app/lib/den"
import { exchangeHandoffAndSignIn } from "@/app/lib/den-handoff"
import { markDesktopSignInInitiated, readOrgSelectionPending } from "@/app/lib/den-sign-in-intent"
import { readSignInReturnTarget, recordSignInReturnTarget } from "@/app/lib/den-sign-in-return"
import { parseManualAuthInput } from "@/app/lib/manual-auth-input"
import { isDesktopRuntime } from "@/app/lib/runtime-env"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { SidebarInset, SidebarProvider, useSidebar } from "@/components/ui/sidebar"
import { SessionHistoryLoading } from "../domains/session/surface/session-history"
import { OwDotTicker } from "./dot-ticker"
import { CloudChatSidebar } from "../domains/session/sidebar/cloud-chat-sidebar"
import { SidebarToggle, HistoryArrows } from "./sidebar-chrome"
import { useViewHistory } from "./view-history"
import { isMacPlatform } from "@/app/utils"
import { remoteThreadKey, type RemoteThreadStart } from "@/lib/remote-session-thread"
import { cloudEngineScope } from "@/react-app/kernel/cloud-engine"
import { useHostedWebRuntime } from "@/react-app/kernel/hosted-web-runtime"
import { workspaceSessionRoute } from "./workspace-routes"
import { useDenAuth } from "@/react-app/kernel/den-auth-context"
import { usePlatform } from "@/react-app/kernel/platform"
import { ForcedSigninPage } from "../domains/cloud/forced-signin-page"
import { WebChatWelcome } from "../domains/session/onboarding/web-chat-welcome"
import { denWebBillingUrl, OpenWorkWebAccessGateScreen } from "../domains/cloud/openwork-web-access-gate"
import { useOrgFeatureState } from "../domains/cloud/use-org-feature"
import { ChatModelContext } from "../kernel/chat-model-context"
import { useChatModelSettingsValue } from "../domains/cloud/use-chat-model-settings"
import { useAutomationDeploymentEnabled } from "../domains/automations/automation-availability"
import { CloudRunComputerPicker, type CloudRunComputerChoice } from "../domains/session/chat/cloud-run-control"
import { CloudTaskComposer } from "../domains/session/chat/cloud-task-composer"
import { useStartCloudRun } from "../domains/session/chat/use-start-cloud-run"
import { loadCloudChat } from "../domains/session/remote-threads/cloud-chat-open"
import { currentCloudChat, peekCloudChat, type CloudChatAddress } from "../domains/session/remote-threads/cloud-chat-snapshots"
import { RemoteSessionHeader, RemoteSessionSurface } from "../domains/session/remote-threads/remote-session-surface"
import { useFollowRemoteThread, useRemoteThreadStore } from "../domains/session/remote-threads/remote-thread-store"
import { useRemoteHelperScope } from "../domains/session/remote-threads/use-remote-helper-scope"
import { useCommandPaletteShortcut } from "./use-shell-shortcuts"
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

function ChatLoading({ label }: { label?: string }) {
  if (label) return <SessionHistoryLoading label={label} />
  return <div className="mx-auto" role="status" aria-label="Loading Cloud chats"><OwDotTicker size="md" /></div>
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
    ? <ForcedSigninPage developerMode={false} phoneWelcome={WebChatWelcome} />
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
  const projects = useOrgFeatureState("chatAndProjects", { memberScope: scope })
  const chatModels = useChatModelSettingsValue({})
  const [params] = useSearchParams()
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
  if (access.isError || access.data?.chatReady === false || !(access.data?.memberCanChat ?? access.data?.memberHasAccess)) return (
    <OpenWorkWebAccessGateScreen
      state={access.isError ? "error" : access.data?.chatReady === false ? "chat_unavailable"
        : access.data?.hasAccess || access.data?.memberCanChat === false ? "not_assigned" : "denied"}
      organizationName={settings.activeOrgName?.trim() ?? ""}
      onManageAccess={() => platform.openLink(denWebBillingUrl(settings.baseUrl))}
      onRetry={() => void access.refetch()}
      onSignOut={signOut}
    />
  )
  const chat = params.get("chat")
  const sessionId = chat === null ? null : cloudChatSchema.shape.sessionId.safeParse(chat).data
  const layout = (
    <SidebarProvider className="h-dvh min-h-0 overflow-hidden max-lg:fixed max-lg:inset-x-0 max-lg:top-[var(--chat-viewport-top,0px)] max-lg:h-[var(--chat-viewport-height,100dvh)]">
      <ChatModelContext.Provider value={chatModels}>
        <CloudChatLayout org={org} scope={scope} client={client} signOut={signOut} />
      </ChatModelContext.Provider>
    </SidebarProvider>
  )
  if (params.has("task") || sessionId === undefined || !projects.resolved || !projects.enabled) return layout
  return <HostedProjectEntry org={org} sessionId={sessionId}>{layout}</HostedProjectEntry>
}

function HostedProjectEntry({ org, sessionId, children }: { org: string; sessionId: string | null; children: ReactNode }) {
  const runtime = useHostedWebRuntime()
  if (runtime === "pending") return <CloudChatNotice><ChatLoading /></CloudChatNotice>
  if (runtime === "cloud") return <Navigate replace to={workspaceSessionRoute(cloudEngineScope(org), sessionId)} />
  return children
}

function NewWebChat({ org, scope, client, onOpen }: { org: string; scope: string; client: DenClient; onOpen: (key: string) => void }) {
  const draftKey = JSON.stringify(["new-cloud-chat", scope])
  const [draft, setDraft] = useState(() => useComposerStateStore.getState().sessions[draftKey]?.draft ?? "")
  const [computer, setComputer] = useState<CloudRunComputerChoice | null>()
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
          {computer?.registered === true ? (
            <p className="mb-2 px-2 text-xs text-muted-foreground">Runs a new session on {computer.label} with its default model. Text only.</p>
          ) : null}
          <CloudTaskComposer draft={draft} onDraftChange={setDraft} context={null} busy={sending}
            onRunTask={() => { throw new Error("This chat needs a Cloud connection.") }}
            cloudThread={{
              draftKey, registered: computer?.registered, running: false, stopping: false, onStop: () => {},
              computerControl: computers.resolved && computers.enabled ? <CloudRunComputerPicker client={client} org={org} scope={scope} selected={computer} busy={sending} onSelect={setComputer} /> : null,
              async send(turn) {
                if (computer && (!computers.resolved || !computers.enabled)) throw new Error("Couldn’t verify computer access. Try again.")
                setSending(true)
                try { await cloud.start({ ...turn, computerId: computer?.id ?? null, noComputer: computer === null, ...(computer?.registered === true ? { registered: true } : {}) }, computers.resolved && computers.enabled) }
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

const commandIdSchema = memberSessionSchema.shape.commandId.unwrap().min(1).refine(id => id === id.trim())

async function readCommandStart(client: DenClient, org: string, commandId: string, signal: AbortSignal): Promise<RemoteThreadStart | null> {
  try {
    const { sessions } = await client.listMemberSessions(org, signal)
    signal.throwIfAborted()
    const session = sessions.find(row => row.commandId === commandId)
    if (!session) return null
    const ref = { commandId }
    const key = remoteThreadKey(ref)
    return {
      key, ref, target: "desktop", toolCallId: key, title: session.title?.trim() || "Task", prompt: null,
      sessionId: session.sessionId, workspaceId: session.workspaceId, computerId: session.computerId,
    }
  } catch (error) {
    if (error instanceof DenApiError && (error.status === 403 || error.status === 404)) return null
    throw error
  }
}

function CloudChatLayout({ org, scope, client, signOut }: { org: string; scope: string; client: DenClient; signOut: () => void }) {
  const { commandPaletteOpen, setCommandPaletteOpen } = useCommandPaletteShortcut()
  const automations = useAutomationDeploymentEnabled()
  const [params, setParams] = useSearchParams()
  const { isMobile, open, setOpenMobile } = useSidebar()
  const history = useViewHistory()
  const taskParam = params.get("task")
  const chatParam = params.get("chat")
  const commandRoute = taskParam !== null
  const selected = taskParam ?? chatParam
  const sessionId = !commandRoute && chatParam !== null ? cloudChatSchema.shape.sessionId.safeParse(chatParam).data ?? null : null
  const commandId = taskParam === null ? null : commandIdSchema.safeParse(taskParam).data ?? null
  const threadKey = commandId ? remoteThreadKey({ commandId }) : sessionId ? remoteThreadKey({ sessionId }) : null
  const address = sessionId ? { org, scope, sessionId } : null
  const credential = useMemo(() => Symbol(), [client])
  const commandCredential = useMemo(() => crypto.randomUUID(), [client])
  const command = useQuery({
    queryKey: ["den", "cloud-chat-web-task", scope, commandCredential, commandId],
    queryFn: ({ signal }) => commandId ? readCommandStart(client, org, commandId, signal) : null,
    enabled: Boolean(commandId), gcTime: 0, retry: false,
  })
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
  const cloudStart = useMemo<RemoteThreadStart | null>(() => sessionId && threadKey && verifiedTitle ? {
    cloudChat: true, key: threadKey, target: "cloud", sessionId, title: verifiedTitle, ref: { sessionId },
    toolCallId: threadKey, prompt: null, computerId: null, workspaceId: null,
  } : null, [sessionId, threadKey, verifiedTitle])
  const start = commandRoute ? (command.isSuccess ? command.data : null) : cloudStart
  useFollowRemoteThread(start, null, null)
  const hasEntry = useRemoteThreadStore(state => {
    const entry = threadKey ? state.threads[threadKey] : null
    return entry?.organizationId === org && Boolean(entry.start.cloudChat) === !commandRoute
  })
  const opened = start && hasEntry ? start.key : null
  const newChat = useCallback(() => {
    setOpenMobile(false)
    if (selected !== null) setParams({})
  }, [selected, setOpenMobile, setParams])
  const openChat = useCallback((key: string) => {
    if (key.startsWith("command:")) {
      const id = commandIdSchema.safeParse(key.slice("command:".length))
      if (!id.success) return
      setOpenMobile(false)
      if (taskParam !== id.data || chatParam !== null) setParams({ task: id.data })
    } else if (key.startsWith("cloud:")) {
      const id = cloudChatSchema.shape.sessionId.safeParse(key.slice("cloud:".length))
      if (!id.success) return
      setOpenMobile(false)
      if (chatParam !== id.data || taskParam !== null) setParams({ chat: id.data })
    }
  }, [chatParam, taskParam, setOpenMobile, setParams])
  const navigation = useMemo(() => ({ scope, verifiedCloudChat: cloudStart, openParent: newChat, openThread: openChat }), [scope, cloudStart, newChat, openChat])
  const unavailable = commandRoute ? !commandId || command.data === null : !sessionId || chat.data?.kind === "unavailable"
  const selectedQuery = commandRoute ? command : chat
  const paused = selectedQuery.fetchStatus === "paused"
  const failed = selectedQuery.isError || (!commandRoute && chat.data?.kind === "error") || paused
  const retry = () => void selectedQuery.refetch()
  const selectedLabel = commandRoute ? "task" : "chat"
  const slot = useId()

  return (
    <ComputerHeaderProvider slot={slot}>
      <CloudChatSidebar threadKey={threadKey} onNew={newChat} onOpen={openChat} signOut={signOut} automations={automations}
        searchOpen={commandPaletteOpen} setSearchOpen={setCommandPaletteOpen} />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden pt-[env(safe-area-inset-top)]" onKeyDown={event => {
        if (event.defaultPrevented || event.repeat || event.altKey || !(isMacPlatform() ? event.metaKey : event.ctrlKey)) return
        if (event.shiftKey && event.key.toLowerCase() === "f") {
          event.preventDefault()
          if (isMobile) setOpenMobile(true)
          setCommandPaletteOpen(true)
        } else if (!event.shiftKey && event.key.toLowerCase() === "n") {
          event.preventDefault()
          newChat()
        }
      }}>
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 sm:px-4">
          {isMobile || !open ? <><SidebarToggle surface="main" /><HistoryArrows history={history} /></> : null}
          {opened ? <RemoteSessionHeader key={opened} threadKey={opened} navigation={navigation} />
            : selected === null ? <span className="min-w-0 flex-1 truncate text-sm font-medium">New chat</span>
              : unavailable || failed ? <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{commandRoute ? "Remote task" : "Cloud chat"}</h1>
                : <span className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{commandRoute ? "Remote task" : "Cloud chat"}</span>}
          <SessionHeaderComputerSlot slot={slot} />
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
                  <p role="status" className="text-xs text-muted-foreground">Couldn’t refresh this {selectedLabel}. Last verified at {new Date(selectedQuery.dataUpdatedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}.</p>
                  <Button size="sm" variant="ghost" disabled={paused || selectedQuery.isFetching} onClick={retry}>Retry</Button>
                </div>
              </div> : null}
              <div className="min-h-0 flex-1"><RemoteSessionSurface key={opened} threadKey={opened} navigation={navigation} /></div>
            </> : (
            <div className="mx-auto w-full max-w-3xl overflow-y-auto px-3 py-8 sm:px-6">
              {unavailable ? (
                <div className="flex flex-col items-start gap-3">
                  <p role="status" className="text-sm text-muted-foreground">This {selectedLabel} isn’t available.</p>
                  <Button size="sm" variant="outline" onClick={newChat}>Start a new chat</Button>
                </div>
              ) : failed ? (
                <div className="flex flex-col items-start gap-3">
                  <p role="alert" className="text-sm text-muted-foreground">{paused ? `You’re offline. Reconnect to open this ${selectedLabel}.` : `Couldn’t open this ${selectedLabel}.`}</p>
                  <Button size="sm" variant="outline" disabled={paused || selectedQuery.isFetching} onClick={retry}>Retry</Button>
                </div>
              ) : <ChatLoading label={`Opening ${selectedLabel}`} />}
            </div>
          )}
        </div>
      </SidebarInset>
    </ComputerHeaderProvider>
  )
}
