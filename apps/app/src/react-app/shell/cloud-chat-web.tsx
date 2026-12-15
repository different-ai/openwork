import { useRef, useState, type ReactNode } from "react"
import { SquarePen } from "lucide-react"
import { CloudTaskComposer } from "../domains/session/chat/cloud-task-composer"
import { useStartCloudRun } from "../domains/session/chat/use-start-cloud-run"
import { CloudRunComputerPicker, type CloudRunComputerChoice } from "../domains/session/chat/cloud-run-control"
import { useComposerStateStore } from "../domains/session/surface/composer-state-store"
import { useMutation, useQuery } from "@tanstack/react-query"
import { LockKeyhole } from "lucide-react"
import { useSearchParams } from "react-router"
import { z } from "zod"
import { cloudChatSchema } from "@openwork/types/den/remote-sessions"

import { buildDenAuthUrl, clearDenSession, createDenClient, DenApiError, denOriginComparisonKey, readDenSettings, selectDenActiveOrganization, type DenClient, type DenOrgSummary } from "@/app/lib/den"
import { exchangeHandoffAndSignIn } from "@/app/lib/den-handoff"
import { markDesktopSignInInitiated, readOrgSelectionPending } from "@/app/lib/den-sign-in-intent"
import { readSignInReturnTarget, recordSignInReturnTarget } from "@/app/lib/den-sign-in-return"
import { parseManualAuthInput } from "@/app/lib/manual-auth-input"
import { isDesktopRuntime } from "@/app/lib/runtime-env"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Sidebar, SidebarContent, SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from "@/components/ui/sidebar"
import { Skeleton } from "@/components/ui/skeleton"
import { remoteSessionRouteId } from "@/lib/remote-session-route"
import type { RemoteThreadStart } from "@/lib/remote-session-thread"
import { useDenAuth } from "@/react-app/kernel/den-auth-context"
import { usePlatform } from "@/react-app/kernel/platform"
import { ForcedSigninPage } from "../domains/cloud/forced-signin-page"
import { denWebBillingUrl, OpenWorkWebAccessGateScreen } from "../domains/cloud/openwork-web-access-gate"
import { useOrgFeatureState } from "../domains/cloud/use-org-feature"
import { RemoteSessionHeader, RemoteSessionSurface } from "../domains/session/remote-threads/remote-session-surface"
import { useFollowRemoteThread, useRemoteThread } from "../domains/session/remote-threads/remote-thread-store"
import { useRemoteHelperScope } from "../domains/session/remote-threads/use-remote-helper-scope"
import { CloudChats } from "../domains/session/sidebar/cloud-chats"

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

function ChatLoading() {
  return (
    <div role="status" className="flex w-full flex-col gap-3 py-5">
      <span className="sr-only">Loading Cloud chats</span>
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-4 w-3/4" />
      <Skeleton className="h-4 w-2/3" />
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
  const settings = readDenSettings()
  const token = settings.authToken?.trim()
  const client = token ? createDenClient({ ...settings, token }) : null
  const org = settings.activeOrgId?.trim() || null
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
  return <SidebarProvider className="h-dvh overflow-hidden"><CloudChatLayout org={org} scope={scope} client={client} /></SidebarProvider>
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
    <div className="mx-auto flex h-full w-full max-w-[640px] flex-col gap-6 px-4 pt-[min(16vh,9rem)] sm:px-6">
      <h2 className="text-center text-lg font-medium tracking-tight text-foreground">What do you need done?</h2>
      <div ref={dock} data-cloud-start-composer="" className="max-lg:mt-auto max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <CloudTaskComposer draft={draft} onDraftChange={setDraft} context={null} busy={sending}
          onRunTask={() => { throw new Error("This chat needs a Cloud connection.") }}
          cloudThread={{
            draftKey, running: false, stopping: false, onStop: () => {},
            computerControl: computers.enabled ? <CloudRunComputerPicker client={client} org={org} scope={scope} selected={computer} busy={sending} onSelect={setComputer} /> : null,
            async send(turn) {
              if (computer && !computers.enabled) throw new Error("Computer access changed. Select a computer again.")
              setSending(true)
              try { await cloud.start({ ...turn, computerId: computer?.id ?? null }) }
              finally { setSending(false) }
            },
          }} />
      </div>
    </div>
  )
}

function CloudChatLayout({ org, scope, client }: { org: string; scope: string; client: DenClient }) {
  const [params, setParams] = useSearchParams()
  const { setOpenMobile } = useSidebar()
  const selected = params.get("chat")
  const parsed = cloudChatSchema.shape.sessionId.safeParse(selected)
  const sessionId = parsed.success ? parsed.data : null
  const threadKey = sessionId ? `cloud:${sessionId}` : null
  const chat = useQuery({
    queryKey: ["den", "cloud-chat-link", scope, sessionId],
    queryFn: async ({ signal }) => {
      const payload = await client.remoteSessionAction(org, "read", { sessionId, cloudChat: true, from: "end", limit: 1 }, signal)
      return z.object({ target: z.literal("cloud"), sessionId: z.literal(sessionId), title: z.string().nullable() }).parse(payload)
    },
    enabled: Boolean(sessionId),
    staleTime: 30_000,
    retry: false,
  })
  const start: RemoteThreadStart | null = sessionId && threadKey && chat.data && !chat.isError ? {
    cloudChat: true, key: threadKey, target: "cloud", sessionId, title: chat.data.title || "Cloud chat", ref: { sessionId },
    toolCallId: threadKey, prompt: null, computerId: null, workspaceId: null,
  } : null
  useFollowRemoteThread(start, null, null)
  const entry = useRemoteThread(threadKey)
  const opened = start && entry?.start.cloudChat && entry.organizationId === org ? start.key : null
  const newChat = () => { setOpenMobile(false); setParams({}) }
  const openChat = (key: string) => { setOpenMobile(false); setParams({ chat: key.slice("cloud:".length) }) }
  const navigation = { scope, verifiedCloudChat: start, openParent: newChat }
  const unavailable = chat.error instanceof DenApiError && [403, 404].includes(chat.error.status)

  return (
    <>
      <Sidebar>
        <SidebarContent>
          <nav aria-label="Cloud chats">
            <div className="px-2 pt-2">
              <Button variant="ghost" size="sm" className="w-full justify-start" onClick={newChat}><SquarePen aria-hidden="true" />New session</Button>
            </div>
            <CloudChats standalone activeId={threadKey ? remoteSessionRouteId(threadKey) : null} onOpen={openChat} />
          </nav>
        </SidebarContent>
      </Sidebar>
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
          <SidebarTrigger aria-label="Toggle Cloud chats sidebar" />
          {opened ? <RemoteSessionHeader key={opened} threadKey={opened} navigation={navigation} /> : <h1 className="text-sm font-medium">Cloud chats</h1>}
        </header>
        <div className="min-h-0 flex-1">
          {selected === null ? <NewWebChat org={org} scope={scope} client={client} onOpen={openChat} />
            : opened ? <RemoteSessionSurface key={opened} threadKey={opened} navigation={navigation} /> : (
            <div className="mx-auto max-w-3xl px-6 py-8 text-sm text-muted-foreground">
              {!sessionId || unavailable ? (
                <p role="status">This Cloud chat isn’t available. Choose another chat.</p>
              ) : chat.isError ? (
                <div className="flex items-center gap-3">
                  <p role="alert">Couldn’t open this Cloud chat.</p>
                  <Button size="sm" variant="outline" onClick={() => void chat.refetch()}>Retry</Button>
                </div>
              ) : <ChatLoading />}
            </div>
          )}
        </div>
      </SidebarInset>
    </>
  )
}
