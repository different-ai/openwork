import { lazy, Suspense, useCallback, useMemo, useRef, useState, type ReactNode } from "react"
import { useLocation, useNavigate, useHref } from "react-router"
import { useQuery } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { isDesktopRuntime } from "@/app/lib/runtime-env"
import { markFeatureUsed } from "@/app/lib/den"
import { t } from "@/i18n"
import { usePlatform } from "../kernel/platform"
import { DeviceReporter } from "../domains/devices/device-reporter"
import { ComputerBridge } from "../domains/session/computer/computer-store"
import { useDenAuth } from "../kernel/den-auth-context"
import { UnassignedPromptContext } from "../domains/session/chat/unassigned-prompt"
import { useOrganizationSession, useOrgFeature, type OrganizationSession } from "../domains/cloud/use-org-feature"
import { useDesktopRestriction } from "../domains/cloud/desktop-config-provider"
import { OrganizationNavigationContext, organizationPath, organizationRoot, type OrganizationNavigation } from "../infra/organization-navigation"
import { organizationReturn } from "../infra/organization-history"
import { useBootState } from "./boot-state"
import { useCommandPaletteShortcut } from "./use-shell-shortcuts"

const loadWorkspace = () => import("@openwork-ee/organization-settings/workspace")
const Workspace = lazy(async () => ({ default: (await loadWorkspace()).Workspace }))

type Visit = { start: string; index: number; id: string; identity: string; drafts: WeakMap<object, object>; durable: boolean; focus: Element | null }
let visit: Visit | null = null

function restoreChatFocus(previous: Element | null) {
  let frames = 0
  function focus() {
    if (previous instanceof HTMLElement && previous.isConnected) return previous.focus()
    const editor = document.querySelector<HTMLElement>('[contenteditable="true"]')
    if (editor) return editor.focus({ preventScroll: true })
    if (++frames < 60 && document.activeElement === document.body) requestAnimationFrame(focus)
  }
  requestAnimationFrame(focus)
}

function membership(session: OrganizationSession) {
  return JSON.stringify([session.baseUrl, session.apiBaseUrl, session.principalId, session.organizationId, session.memberId])
}

function visitDraft(drafts: WeakMap<object, object>, owner: object) {
  const draft = drafts.get(owner) ?? {}
  drafts.set(owner, draft)
  return draft
}

function currentVisit(state: unknown) {
  if (!visit || !state || typeof state !== "object" || !("organizationVisit" in state) || state.organizationVisit !== visit.id ||
    !("depth" in state) || typeof state.depth !== "number" || !Number.isSafeInteger(state.depth) || state.depth < 1) return null
  return { ...visit, depth: state.depth }
}

export function organizationRuntime(location: { pathname: string; state: unknown }, desktop: boolean) {
  return organizationPath(location.pathname) && (currentVisit(location.state)?.durable ?? !desktop)
}

export function OrganizationSurface({ children, durable = false }: { children?: ReactNode; durable?: boolean }) {
  const { verifiedIdentity } = useDenAuth()
  const prompt = useMemo(() => ({ text: "" }), [verifiedIdentity?.principalId, verifiedIdentity?.organizationId])
  return <UnassignedPromptContext.Provider value={verifiedIdentity ? prompt : null}>
    {!durable && isDesktopRuntime() && <DesktopServices />}
    <OrganizationPage durable={durable}>{children}</OrganizationPage>
  </UnassignedPromptContext.Provider>
}

function DesktopServices() {
  const computersEnabled = useOrgFeature("computers")
  return <><ComputerBridge /><DeviceReporter computersEnabled={computersEnabled} /></>
}

function OrganizationPage({ children, durable }: { children?: ReactNode; durable: boolean }) {
  const location = useLocation()
  const navigate = useNavigate()
  const platform = usePlatform()
  const restricted = useDesktopRestriction("allowControlSettings")
  const { session, isLoading, isError, refresh, verification } = useOrganizationSession({ active: !restricted })
  const policy = useQuery({
    queryKey: ["den", "organization-settings", "navigation"],
    queryFn: () => import("@openwork-ee/organization-settings/access"),
    enabled: Boolean(session),
    staleTime: Infinity, retry: false,
  })
  const access = useMemo(() => session && policy.data?.organizationAccess(session.context), [session, policy.data])
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const action = useMemo<OrganizationNavigation | null>(() => {
    if (!session || !access || restricted) return null
    const cancel = () => clearTimeout(timer.current)
    return {
      allowed: destination => access.allowed("/dashboard/" + destination),
      open: destination => {
        cancel()
        if (!session.isCurrent()) return
        const path = destination ? "/dashboard/" + destination : access.home
        if (!access.allowed(path)) return
        markFeatureUsed("organizationSetting")
        const start = location.pathname + location.search + location.hash
        visit = { start, index: window.history.state?.idx, id: crypto.randomUUID(), identity: membership(session), drafts: new WeakMap(), durable, focus: document.activeElement }
        navigate(organizationRoot + path.slice(10), { state: { organizationVisit: visit.id, depth: 1 } })
      },
      warm: () => {
        cancel()
        timer.current = setTimeout(() => {
          if (navigator.onLine && !document.hidden && session.isCurrent()) {
            void loadWorkspace().then(module => session.isCurrent() && module.warmHome(access.home)).catch(() => undefined)
          }
        }, 80)
      },
      cancel,
    }
  }, [access, durable, location, navigate, restricted, session])
  const active = organizationPath(location.pathname)
  const verifiedMembership = session?.invitationVisit
  const directLinkDraft = useMemo(() => active && verifiedMembership ? {} : undefined, [active, verifiedMembership])
  const { commandPaletteOpen, setCommandPaletteOpen } = useCommandPaletteShortcut(active)
  const [drawer, setDrawer] = useState(false)
  const base = useHref(organizationRoot)
  const href = useCallback((path: string) => base + path.slice(10), [base])
  const { markRouteReady } = useBootState()
  if (!active) return <OrganizationNavigationContext.Provider value={action}>{children}</OrganizationNavigationContext.Provider>
  const origin = currentVisit(location.state)
  const known = origin && session && origin.identity === membership(session) ? origin : null
  const title = t("status.organization_settings")
  const leave = () => {
    if (known) {
      const back = organizationReturn(known, window.history)
      if (typeof back === "number") navigate(back)
      else navigate(back, { replace: true })
      restoreChatFocus(known.focus)
    } else navigate("/session", { replace: true })
  }
  const go = (path: string, replace: boolean) => {
    setDrawer(false)
    const to = organizationRoot + path.slice(10)
    if (to === location.pathname + location.search + location.hash) return
    navigate(to, { replace, state: known ? { organizationVisit: known.id, depth: known.depth + (replace ? 0 : 1) } : null })
  }
  const path = "/dashboard" + location.pathname.replace(/^.*\/settings\/organization/, "") + location.search + location.hash
  const pending = <div className="grid h-dvh place-content-center" role="status" aria-label={title}><div className="h-9 w-60 animate-pulse rounded-lg bg-muted" /></div>
  return <div ref={markRouteReady} className="h-dvh w-full" data-testid="organization-settings">
    {!restricted && (isLoading || (session && policy.isLoading)) ? pending :
      !session || !access || !action || (origin && !known) ? <main className="grid h-full place-content-center gap-4 p-6">
        <h1 className="font-semibold">{title}</h1>
        <p role="status">{isError || policy.isError ? "Couldn’t verify organization access." : "Organization settings are unavailable for this account."}</p>
        <Button onClick={leave}>Back to OpenWork</Button>
        {isError || policy.isError ? <Button variant="outline" onClick={() => { void refresh(); void policy.refetch() }}>Try again</Button> : null}
      </main> : <Suspense fallback={pending}>
        {path === "/dashboard" || path === "/dashboard/" || !location.pathname.startsWith(organizationRoot)
          ? <div ref={node => { if (node) go(path === "/dashboard" || path === "/dashboard/" ? access.home : path, true) }} />
          : <Workspace desktop={isDesktopRuntime()} key={session.scopeKey} invitationVisit={known ? visitDraft(known.drafts, session.invitationVisit) : directLinkDraft} session={session} access={access} path={path} entry={location.key} title={title}
            href={href} navigate={go} external={url => platform.openLink(url)} close={leave} refresh={refresh}
            traverse={n => navigate(n)} palette={commandPaletteOpen} setPalette={setCommandPaletteOpen}
            drawer={(rail, icon) => <Sheet open={drawer} onOpenChange={setDrawer}>
              <SheetTrigger aria-label="Organization menu" className="rounded p-2 hover:bg-muted md:hidden">{icon}</SheetTrigger>
              <SheetContent side="left" className="w-[min(280px,85vw)] p-0" data-organization-settings="">
                <SheetTitle className="sr-only">{title}</SheetTitle>{rail}
              </SheetContent>
            </Sheet>} />}
      </Suspense>}
    {verification}
  </div>
}
