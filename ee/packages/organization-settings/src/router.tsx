import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { createContext, use, useCallback, useContext, useMemo, useState, type ReactNode } from "react"
import OrganizationLink from "./navigation"
import { pagePatterns, pages } from "./pages"
import { type Destination } from "./routes"
import { loadPluginImportDraft } from "../../../apps/den-web/app/(den)/dashboard/_components/plugin-import-draft"

const Active = createContext<Destination | null>(null)

function Loaded({ content }: { content: Promise<ReactNode> }) {
  return use(content)
}

const pending = new WeakMap<Destination, Promise<ReactNode>>()

function PageBody({ pattern }: { pattern: string }) {
  const active = useContext(Active)
  const content = useMemo(() => {
    if (active?.page !== pattern) return null
    if (pattern === "plugins/new" && active.input.search.import === "1" && !loadPluginImportDraft()) {
      return Promise.resolve(<p role="alert">Import preview expired. <OrganizationLink href="/dashboard/plugins/import">Preview the plugin again</OrganizationLink></p>)
    }
    const result = pending.get(active) ?? pages[active.page](active.input)
    pending.set(active, result)
    return result
  }, [active, pattern])
  return content ? <Loaded content={content} /> : null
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

export function SettingsRouter({ active }: { active: Destination }) {
  const pathname = active.url.pathname
  const [router] = useState(() => createSettingsRouter(pathname))
  const project = useCallback((node: HTMLDivElement | null) => {
    if (node && router.history.location.pathname !== pathname) router.history.replace(pathname)
  }, [pathname, router])
  return <div ref={project} className="min-w-0">
    <Active.Provider value={active}>
      <RouterProvider router={router} />
    </Active.Provider>
  </div>
}

