import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { createContext, useCallback, useContext, useState, useSyncExternalStore, type ReactNode } from "react"
import OrganizationLink from "./navigation"
import { pagePatterns, pages } from "./pages"
import { type Destination } from "./routes"
import { loadPluginImportDraft } from "../../../apps/den-web/app/(den)/dashboard/_components/plugin-import-draft"

type Result = { content: ReactNode } | { error: unknown } | null
const Active = createContext<ReturnType<typeof preparePage> | null>(null)

// Import the screen at activation, in parallel with any directory read. Only the
// active match mounts the screen or runs its hooks. Keep the frame synchronous.
export function preparePage(active: Destination) {
  let result: Result = null
  const listeners = new Set<() => void>()
  function publish(value: Result) {
    result = value
    for (const listener of listeners) listener()
  }
  if (active.page === "plugins/new" && active.input.search.import === "1" && !loadPluginImportDraft()) {
    publish({ content: <p role="alert">Import preview expired. <OrganizationLink href="/dashboard/plugins/import">Preview the plugin again</OrganizationLink></p> })
  } else {
    void pages[active.page](active.input).then(content => publish({ content }), error => publish({ error }))
  }
  return {
    active,
    read: () => result,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

function Loaded({ screen }: { screen: ReturnType<typeof preparePage> }) {
  const next = useSyncExternalStore(screen.subscribe, screen.read)
  // A query-only replacement (for example consuming editTeam) must not
  // unmount the editor. A new pathname always gets a distinct Loaded key.
  const [last, setLast] = useState(next)
  if (next && next !== last) setLast(next)
  const result = next ?? last
  if (!result) return <div role="status" aria-label="Loading page" className="mx-6 my-8 h-24 rounded bg-muted" />
  if ("error" in result) throw result.error
  return result.content
}

function PageBody({ pattern }: { pattern: string }) {
  const screen = useContext(Active)
  return screen?.active.page === pattern ? <Loaded key={screen.active.url.pathname} screen={screen} /> : null
}

function createSettingsRouter(initial: string) {
  const root = createRootRoute()
  const children = pagePatterns.map(pattern => createRoute({
    getParentRoute: () => root,
    path: "/dashboard/" + pattern.replace(/\[([^\]]+)\]/g, "$$$1"),
    component: () => <PageBody pattern={pattern} />,
  }))
  return createRouter({
    routeTree: root.addChildren(children),
    history: createMemoryHistory({ initialEntries: [initial] }),
    defaultPreload: false,
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
    defaultErrorComponent: ({ error }) => { throw error },
    defaultNotFoundComponent: () => <p>Page unavailable</p>,
  })
}

export function SettingsRouter({ screen }: { screen: ReturnType<typeof preparePage> }) {
  const pathname = screen.active.url.pathname
  const [router] = useState(() => createSettingsRouter(pathname))
  const project = useCallback((node: HTMLDivElement | null) => {
    if (node && router.history.location.pathname !== pathname) router.history.replace(pathname)
  }, [pathname, router])
  return <div ref={project} className="min-w-0">
    <Active.Provider value={screen}>
      <RouterProvider router={router} />
    </Active.Provider>
  </div>
}
