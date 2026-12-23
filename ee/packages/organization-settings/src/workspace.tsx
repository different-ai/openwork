import "./styles.css"
import { restorePosition } from "./scroll"
import { Component, lazy, Suspense, useCallback, useMemo, useRef, useState, type ReactNode } from "react"
import { type QueryClient, QueryClientContext, useQuery, useQueryClient } from "@tanstack/react-query"
import { createVisitClient, requireOnlineWrite } from "./visit-client"
import { MessagesSquare, ChevronDown, Menu } from "lucide-react"
import { installDashboardHost, type DashboardHost } from "../../../apps/den-web/app/(den)/_lib/dashboard-host"
import { parseOrgContextPayload, type DenOrgContext } from "../../../apps/den-web/app/(den)/_lib/den-org"
import { DenToastProvider } from "../../../apps/den-web/app/(den)/dashboard/_components/den-toast"
import { WorkbotDraftGuard } from "../../../apps/den-web/app/(den)/dashboard/_components/workbot-draft-guard"
import { OrgDashboardProvider } from "../../../apps/den-web/app/(den)/dashboard/_providers/org-dashboard-provider"
import { DenSearchBar, type DenSearchBarHandle } from "../../../apps/den-web/app/(den)/dashboard/_components/command-palette/den-search-bar"
import { adminRouteLockedMessage } from "../../../apps/den-web/app/(den)/dashboard/_lib/admin-route-access"
import OrganizationLink, { DashboardRedirect, NavigationContext, type Navigation } from "./navigation"
import { type OrganizationAccess } from "./access"
import { pages } from "./pages"
import { canonical, destination, hosted, needsDirectory, privateFields, type Destination } from "./routes"
import { preparePage, SettingsRouter } from "./router"

const Palette = lazy(() => import("../../../apps/den-web/app/(den)/dashboard/_components/command-palette/den-command-palette").then(m => ({ default: m.DenCommandPalette })))

type Props = {
  desktop: boolean
  invitationVisit?: object
  access: OrganizationAccess
  session: {
    scopeKey: string
    organizationId: string
    memberId: string
    baseUrl: string
    apiBaseUrl: string
    user: { id: string; email: string; name: string | null }
    fetch: DashboardHost["request"]
    isCurrent: () => boolean
    readOrganization: (view: "full" | "settings", signal?: AbortSignal) => Promise<unknown>
  }
  path: string
  entry: string
  href: (path: string) => string
  navigate: (path: string, replace: boolean) => void
  traverse: (n: number) => void
  historyControls?: (nav: Pick<Navigation, "back" | "forward">) => ReactNode
  external: (url: string) => void
  close: () => void
  refresh: () => Promise<void>
  title: string
  palette: boolean
  setPalette: (open: boolean) => void
  drawer: (rail: ReactNode, trigger: ReactNode) => ReactNode
}

export function warmHome(home: string) {
  const target = destination(new URL(home, "https://settings.invalid"))
  if (target) return pages[target.page](target.input)
}

function loading(title: string) {
  return <div role="status" aria-label={title} className="mx-auto max-w-[760px] space-y-5 px-6 py-8">
    <div className="h-6 w-1/3 rounded bg-muted" />
    {[0, 1, 2, 3].map(i => <div key={i} className="h-11 rounded bg-muted" />)}
  </div>
}

class Recovery extends Component<{ children: ReactNode; go: Navigation["go"]; retry: () => void; path: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }
  componentDidUpdate(previous: { path: string }) {
    if (this.state.error && previous.path !== this.props.path) this.setState({ error: null })
  }
  componentDidCatch(error: Error) {
    if (error instanceof DashboardRedirect && error.message.startsWith("/dashboard/")) this.props.go(error.message, true)
  }
  render() {
    if (!this.state.error) return this.props.children
    return <div role="alert" className="p-6">This page couldn’t be opened. <button className="underline" onClick={() => { this.props.retry(); this.setState({ error: null }) }}>Try again</button></div>
  }
}

function directory(session: Props["session"]) {
  return {
    queryKey: ["den", "organization-settings", session.scopeKey, "directory"],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const context = parseOrgContextPayload(await session.readOrganization("full", signal))
      if (!context || context.organization.id !== session.organizationId || context.currentMember.id !== session.memberId || !session.isCurrent()) throw new Error("Organization access changed.")
      return context
    },
    staleTime: 30000, gcTime: 120000, retry: false,
  }
}

function createVisit(app: QueryClient, session: Props["session"]) {
  const prefix = "organization-settings:" + session.scopeKey + ":"
  const client = createVisitClient(app, prefix)
  const owned = (query: { queryHash: string }) => query.queryHash.startsWith(prefix)
  let timer: ReturnType<typeof setTimeout> | undefined
  let codeBusy = false
  let dataBusy = false
  const cancel = () => clearTimeout(timer)
  function warm(target: Destination) {
    cancel()
    if (!navigator.onLine || document.hidden || ("connection" in navigator && navigator.connection && typeof navigator.connection === "object" && "saveData" in navigator.connection && navigator.connection.saveData)) return
    timer = setTimeout(() => {
      if (!session.isCurrent() || document.hidden || codeBusy) return
      codeBusy = true
      void pages[target.page](target.input).catch(() => undefined).finally(() => { codeBusy = false })
      if (dataBusy || target.url.search) return
      if (target.page === "plugins" || target.page === "mcp-connections") {
        dataBusy = true
        void prefetch(target.page).catch(() => undefined).finally(() => { dataBusy = false })
      }
    }, 80)
  }
  async function prefetch(page: string) {
    if (page === "plugins") {
      const { pluginDirectoryOptions } = await import("../../../apps/den-web/app/(den)/dashboard/_components/plugin-data")
      if (session.isCurrent()) await client.prefetchInfiniteQuery(pluginDirectoryOptions(client, session.organizationId, session.memberId, { q: "", teamId: null, memberId: null, ownerId: null }))
    } else {
      const { mcpConnectionsQueryOptions } = await import("../../../apps/den-web/app/(den)/dashboard/_components/mcp-connections-data")
      if (session.isCurrent()) await client.prefetchQuery(mcpConnectionsQueryOptions(session.organizationId, "manageable"))
    }
  }
  function dispose() {
    cancel()
    client.removeQueries({ predicate: owned })
    client.getMutationCache().clear()
  }
  return { client, cancel, warm, dispose }
}

function scopeSummary(context: DenOrgContext) {
  const { organization, currentMember } = context
  return {
    ...organization, role: currentMember.role, orgMemberId: currentMember.id, membershipId: currentMember.id,
    memberCount: context.members.length, planTier: null, isSandbox: false, isActive: true,
  }
}

export function Workspace(props: Props) {
  return <WorkbotDraftGuard>{guard => <Content {...props} guard={guard} />}</WorkbotDraftGuard>
}

function Content(props: Props & { guard: (action: () => void) => void }) {
  const app = useQueryClient()
  const [visit] = useState(() => createVisit(app, props.session))
  const [mounted, setMounted] = useState(false)
  const current = useRef(props)
  const [attempt, setAttempt] = useState(0)
  const [preview, setPreview] = useState<string | null>(null)
  const [filters, setFilters] = useState(() => new Map<string, Record<string, string>>())
  const lifetime = useRef<AbortController | null>(null)
  const [host] = useState<DashboardHost>(() => ({
    organizationId: props.session.organizationId, scopeKey: props.session.scopeKey,
    location: () => new URL(displayUrl.current),
    invitationVisit: props.invitationVisit, desktop: props.desktop,
    request: (path, init, timeout) => {
      const signal = lifetime.current?.signal
      if (!signal) return Promise.reject(new DOMException("Settings closed", "AbortError"))
      if (init.method && init.method.toUpperCase() !== "GET") requireOnlineWrite()
      return current.current.session.fetch(path, {
        ...init, signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal,
      }, timeout)
    },
    navigate: (href, replace) => go(href, replace),
  }))
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const controller = new AbortController()
    lifetime.current = controller
    const remove = installDashboardHost(host)
    setMounted(true)
    return () => { lifetime.current = null; controller.abort(); remove(); visit.dispose() }
  }, [host, visit])
  const go = useCallback((href: string, replace = false) => {
    const p = current.current
    if (!p.session.isCurrent()) return
    visit.cancel()
    const url = new URL(href, displayUrl.current)
    if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) return
    if (url.origin === new URL(p.session.baseUrl).origin && url.pathname === "/dashboard") {
      p.guard(() => p.navigate(p.access.home, replace))
      return
    }
    if (url.origin === new URL(p.session.baseUrl).origin && url.pathname.startsWith("/dashboard/")) {
      const path = canonical(url, p.access.context)
      if (path) {
        const navigate = () => {
          const fields = privateFields(url)
          setFilters(previous => {
            if (!previous.has(path) && !Object.keys(fields).length) return previous
            const next = new Map(previous)
            if (next.size >= 50) next.delete(next.keys().next().value ?? "")
            next.set(path, fields)
            return next
          })
          p.navigate(path, replace)
        }
        if (url.pathname === displayUrl.current.pathname) navigate()
        else p.guard(navigate)
        return
      }
      if (!hosted.has(url.pathname.slice(11)) && !/^\/dashboard\/(library|automations|connected-apps|my-computers|my-usage|my-bot|web|model-connections|your-connections)(\/|$)/.test(url.pathname)) return
    }
    if (url.protocol === "https:" || url.origin === new URL(p.session.baseUrl).origin || ["localhost", "127.0.0.1"].includes(url.hostname)) p.external(url.href)
  }, [visit])
  current.current = props
  const url = useMemo(() => new URL(props.path, props.session.baseUrl), [props.path, props.session.baseUrl])
  const localUrl = useMemo(() => {
    const link = new URL(url)
    for (const [key, value] of Object.entries(filters.get(props.path) ?? {})) link.searchParams.set(key, value)
    return link
  }, [filters, props.path, url])
  const displayUrl = useRef(localUrl)
  displayUrl.current = localUrl
  const normalized = canonical(url, props.access.context)
  const active = useMemo(() => normalized === props.path ? destination(url) : null, [normalized, props.path, url])
  const permitted = active && props.access.allowed(url.pathname) ? active : null
  const screen = useMemo(() => permitted && preparePage(permitted, host), [permitted, host, attempt])
  const request = useQuery({ ...directory(props.session), enabled: Boolean(mounted && permitted && needsDirectory(permitted.page)) }, visit.client)
  const context = useMemo(() => request.data
    ? {
      ...props.access.context,
      organization: { ...props.access.context.organization, owner: request.data.organization.owner },
      members: request.data.members,
      invitations: request.data.invitations,
      teams: request.data.teams,
    }
    : props.access.context, [request.data, props.access.context])
  const refresh = useCallback(async () => {
    const { session, refresh } = current.current
    if (!lifetime.current || !session.isCurrent()) return
    await Promise.all([
      refresh(),
      visit.client.invalidateQueries({ queryKey: directory(session).queryKey }),
      visit.client.invalidateQueries({ queryKey: ["den", "organization-settings", session.scopeKey, "billing"], refetchType: "none" }),
    ])
  }, [visit])
  const navigation = useMemo<Navigation>(() => ({
    url: localUrl, go, apiBaseUrl: props.access.publicApiUrl ?? props.session.apiBaseUrl, orgMode: props.access.orgMode,
    user: { ...props.session.user, authProviders: [] },
    href: href => {
      const link = new URL(href, url)
      const internal = link.origin === url.origin && link.pathname.startsWith("/dashboard/") && canonical(link, context)
      return internal ? props.href(internal) : link.href
    },
    back: () => current.current.guard(() => current.current.traverse(-1)), forward: () => current.current.guard(() => current.current.traverse(1)),
    refresh, cancel: visit.cancel,
    warm: href => {
      const link = new URL(href, url)
      const target = link.origin === url.origin && destination(link)
      if (target && props.access.allowed(link.pathname)) visit.warm(target)
    },
  }), [context, go, props.access, props.href, props.session, refresh, localUrl, url, visit])
  const redirect = useCallback((node: HTMLDivElement | null) => {
    if (node && normalized && normalized !== props.path) go(normalized, true)
  }, [go, normalized, props.path])
  const fixed = useMemo(() => ({ context, organization: scopeSummary(context), refresh, previewName: setPreview }), [context, refresh])
  return <div ref={attach} data-organization-settings="" className="h-dvh w-full overflow-hidden bg-background text-foreground">
    <div ref={redirect} />
    {mounted && <QueryClientContext.Provider value={visit.client}>
      <NavigationContext.Provider value={navigation}>
        <DenToastProvider><OrgDashboardProvider fixed={fixed}>
          <Frame {...props} close={() => props.guard(props.close)} context={context} nav={navigation} preview={preview}>
            {!permitted || !screen ? <div className="p-6" role="status">{active ? adminRouteLockedMessage(url.pathname) : "This page isn’t available."}</div>
              : needsDirectory(permitted.page) && !request.data && request.isError ? <div role="alert" className="p-6">Couldn’t load people. <button className="underline" onClick={() => void request.refetch()}>Try again</button></div>
              : needsDirectory(permitted.page) && !request.data ? loading(props.title)
              : <Recovery path={props.path} go={go} retry={() => setAttempt(value => value + 1)}>
                <Suspense fallback={loading(props.title)}><SettingsRouter screen={screen} /></Suspense>
              </Recovery>}
          </Frame>
        </OrgDashboardProvider></DenToastProvider>
      </NavigationContext.Provider>
    </QueryClientContext.Provider>}
  </div>
}

function Frame(props: Props & { preview: string | null; context: DenOrgContext; nav: Navigation; children: ReactNode }) {
  const { nav, context, access } = props
  const search = useRef<DenSearchBarHandle>(null)
  const path = nav.url.pathname
  const mapped = path.startsWith("/dashboard/custom-llm-providers") ? "/dashboard/ai-gateway"
    : path === "/dashboard/integrations/github" ? "/dashboard/plugins"
    : path === "/dashboard/brand-appearance" ? "/dashboard/marketplaces" : path
  const selected = (href: string, exact = false) => mapped === href || (!exact && mapped.startsWith(href + "/"))
  const [expanded, setExpanded] = useState(true)
  const links = access.sections.flatMap(section => section.items.flatMap(item => item.children ?? [item]))
  const label = links.filter(link => selected(link.href)).sort((a,b) => b.href.length - a.href.length)[0]?.label
  const orgName = props.preview ?? context.organization.name
  const title = path === "/dashboard/org-settings" ? props.title : path === "/dashboard/billing/invoices" ? "Invoices" : label ?? props.title
  const positions = useRef(new Map<string, number>())
  const restore = useCallback((node: HTMLElement | null) => {
    if (!node) return
    node.focus({ preventScroll: true })
    return restorePosition(node, positions.current.get(props.entry) ?? 0, nav.url.hash.slice(1))
  }, [props.entry, nav.url.hash])
  const rail = <aside className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
    <div data-sidebar-titlebar="" className="hidden h-[52px] shrink-0 items-center border-b border-border px-2 md:flex">
      {props.historyControls?.(nav)}
    </div>
    <button className="mx-3 mt-3 flex items-center gap-2 rounded-md px-3 py-1.5 text-sm hover:bg-accent" onClick={props.close}><MessagesSquare size={16} />Back to OpenWork</button>
    <nav aria-label={props.title} className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
      {access.sections.map(section => <section key={section.label} className="mb-5">
        <h2 className="mb-1 px-3 text-xs font-medium text-muted-foreground">{section.label}</h2>
        {section.items.map(item => {
          const current = item.children ? item.children.some(child => selected(child.href)) : selected(item.href, item.exact)
          return <div key={item.label}>
            <OrganizationLink href={item.href} aria-current={current && !item.children ? "page" : undefined}
              aria-expanded={item.children ? current || expanded : undefined}
              className="flex h-8 items-center gap-2 rounded-md px-3 text-sm hover:bg-accent"
              onClick={event => {
                if (!item.children) return
                if (event.currentTarget.closest('[role="dialog"]')) {
                  event.preventDefault()
                  setExpanded(value => !value)
                } else setExpanded(true)
              }}>
              <item.icon size={16} strokeWidth={1.5} />{item.label}
              {item.badge && <span className="ml-auto text-xs text-muted-foreground">{item.badge}</span>}
              {item.children && <ChevronDown size={14} className={current || expanded ? "ml-auto" : "ml-auto -rotate-90"} />}
            </OrganizationLink>
            {item.children && (current || expanded) && item.children.map(child => <OrganizationLink key={child.href} href={child.href}
              className="flex h-8 items-center rounded-md pl-9 text-sm hover:bg-accent" aria-current={selected(child.href) ? "page" : undefined}>{child.label}</OrganizationLink>)}
          </div>
        })}
      </section>)}
    </nav>
    <div className="flex items-center gap-2 border-t border-border p-4">
      <span className="grid size-8 place-content-center rounded-lg bg-accent font-medium">{orgName.slice(0, 1)}</span>
      <div className="min-w-0"><div className="truncate font-medium">{orgName}</div><span className="text-xs capitalize text-muted-foreground">{context.currentMember.role}</span></div>
    </div>
  </aside>
  return <div className="flex h-full min-h-0 flex-col">
    <div className="flex min-h-0 flex-1">
      <div className="hidden w-[260px] shrink-0 border-r border-border md:block">{rail}</div>
      <div className="flex min-w-0 flex-1 flex-col">
        <header data-settings-titlebar="" className="flex h-[52px] shrink-0 items-center gap-3 border-b border-border px-4">
          {props.drawer(rail, <Menu size={18} />)}
          <div className="flex shrink-0 md:hidden">{props.historyControls?.(nav)}</div>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm font-semibold" aria-live="polite">{title}</h1>
            <div className="truncate text-xs text-muted-foreground md:hidden">{orgName}</div>
          </div>
          <DenSearchBar ref={search} onOpen={() => props.setPalette(true)} />
          <OrganizationLink href="https://openworklabs.com/docs" className="text-sm text-muted-foreground">Docs</OrganizationLink>
        </header>
        <main ref={restore} onScroll={event => {
          if (positions.current.size >= 100 && !positions.current.has(props.entry)) positions.current.delete(positions.current.keys().next().value ?? "")
          positions.current.set(props.entry, event.currentTarget.scrollTop)
        }} tabIndex={-1} aria-label={title} className="min-h-0 min-w-0 flex-1 overflow-auto focus-visible:ring-1"
          onClick={event => {
            const link = event.target instanceof Element && event.target.closest("a")
            if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || link.hasAttribute("download")) return
            const href = link.getAttribute("href")
            if (href && /^(#|\/dashboard\/|https?:)/.test(href)) { event.preventDefault(); nav.go(href) }
          }}>
          <div className="flow-root">{props.children}</div>
        </main>
      </div>
    </div>
    {props.palette && <Suspense fallback={null}><Palette open onOpenChange={open => { props.setPalette(open); if (!open) search.current?.focus() }} interceptNavigation={href => { nav.go(href); return true }} /></Suspense>}
  </div>
}
