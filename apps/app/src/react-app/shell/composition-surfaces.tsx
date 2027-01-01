import { useCallback, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router";
import { Check, ChevronDown, SlidersHorizontal, PanelTop } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { toast } from "@/components/ui/sonner";
import { glyph, SourceBoundary, useSourceProblem, useSourceUI, type SourceUI } from "@/react-app/kernel/modules/composition";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { organizationModuleRoute, workspaceSessionRoute } from "./workspace-routes";

function ExtensionUpdate({ ui, source, inPage }: { ui: SourceUI; source: string; inPage: boolean }) {
  const name = ui.app.sources.find(item => item.id === source)?.name ?? "This extension";
  return <PublicPart path="app.extensionUpdate" value={{ name, inPage, label: "Update", disabled: ui.locked, invoke: () => ui.update(source) }}>
    {({ label, disabled, invoke }) => {
      const Row = inPage ? "div" : SidebarMenuItem;
      return <Row role="status" data-extension-update={source}
        className={inPage ? "flex items-center gap-3 border-b border-border px-4 py-2 text-sm" : "flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground"}>
        <p className="min-w-0 flex-1">{name} has an update.{inPage ? " Anything unsaved on this page will be lost." : ""}</p>
        <Button variant="outline" size="sm" disabled={disabled} aria-label={`${label} ${name}`} onClick={invoke}>{label}</Button>
      </Row>;
    }}
  </PublicPart>;
}

const versionOf = (ui: SourceUI, source: string) => ui.app.sources.find(item => item.id === source)?.digest ?? "";

export function CompositionSidebar() {
  const ui = useSourceUI();
  const problem = useSourceProblem();
  return <>
    {problem && <SidebarMenuItem><p role="alert" className="px-2 py-1 text-xs text-muted-foreground">{problem}</p></SidebarMenuItem>}
    {ui && <ReviewedItems ui={ui} />}
  </>;
}

function ReviewedItems({ ui }: { ui: SourceUI }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { isMobile, setOpenMobile } = useSidebar();
  const openSource = ui.resolved.pages.find(row => row.node.visible && row.node.props.path === ui.resolved.report.state.activePage)?.source;
  return <>
    <SidebarMenuItem className="my-1 flex min-w-0 items-center gap-1"
      data-extension-pins={ui.app.sources.filter(item => !item.failed).map(item => item.id + "@" + item.version).join(",")}>
      <PublicPart path="sidebar.switcher" value={{ version: ui.app.version, locked: ui.locked }}>
        <DropdownMenu>
          <DropdownMenuTrigger disabled={ui.locked} render={<Button variant="outline" size="sm" aria-label="Switch OpenWork app"
            className="min-w-0 flex-1 justify-between rounded-lg bg-sidebar text-[13px] text-sidebar-foreground" />}>
            <PublicPart path="sidebar.switcher.name" value={{ label: ui.app.name }}>
              {({ label }) => <span className="truncate">{label}</span>}
            </PublicPart>
            <ChevronDown className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-56 rounded-2xl">
            {ui.apps.map(app => <DropdownMenuItem key={app.id} aria-label={app.name} onClick={() => ui.select(app.id)}>
              <Check className={app.id === ui.app.id ? "size-4" : "size-4 invisible"} />
              <span className="min-w-0 flex-1 truncate">{app.name}</span>
              <PublicPart path="sidebar.switcher.version" value={{ label: app.version, current: app.id === ui.app.id }}>
                {({ label }) => <span className="text-xs text-muted-foreground">{label}</span>}
              </PublicPart>
            </DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </PublicPart>
      <Button size="icon" variant="ghost" disabled={ui.locked || !ui.review} aria-busy={!ui.review}
        aria-label={ui.review ? "Customize app" : "Checking app services"} title={ui.review ? "Customize app" : "Checking app services"} onClick={ui.review}>
        <SlidersHorizontal className="size-4" />
      </Button>
    </SidebarMenuItem>
    {ui.resolved.report.features.some(item => item.error) &&
      <SidebarMenuItem><p role="alert" className="px-2 py-1 text-xs text-muted-foreground">Some features could not load. Open Customize app for details.</p></SidebarMenuItem>}
    {ui.updates.filter(source => source !== openSource).map(source =>
      <ExtensionUpdate key={"update/" + source} ui={ui} source={source} inPage={false} />)}
    {ui.resolved.sidebar.filter(row => row.node.visible).map(({ node, item, source }) => {
      const Render = item.render;
      const Icon = glyph(item.icon, PanelTop);
      const path = item.link?.startsWith("/") || item.link?.startsWith("https://") ? item.link : node.props.link;
      const props = ui.props(source, node.id);
      const open = () => {
        if (!(item.action ? ui.current() : ui.mounted(source))) return;
        if (isMobile) setOpenMobile(false);
        if (item.action) {
          try { Promise.resolve(item.action(props)).catch(() => toast.error("The app action could not finish.")); }
          catch { toast.error("The app action could not finish."); }
        } else if (path.startsWith("https://")) window.open(path, "_blank", "noopener,noreferrer");
        else navigate(path);
      };
      return <SidebarMenuItem key={ui.instance + node.id} data-source-owner={node.owner}
        data-source-version={ui.app.sources.find(item => item.id === source)?.version} data-public-ui={node.id}>
        <SourceBoundary key={versionOf(ui, source)}>
          {Render ? <Render {...props} /> : <SidebarMenuButton type="button" isActive={path === (ui.resolved.report.state.activePage ?? pathname)}
            className="text-sidebar-foreground/80" tooltip={item.label} onClick={open}>
            <Icon className="size-4" /><span className="truncate">{item.label}</span>
          </SidebarMenuButton>}
        </SourceBoundary>
      </SidebarMenuItem>;
    })}
  </>;
}

export function useCompositionPage(requested: string, workspace: string | null | undefined) {
  const ui = useSourceUI();
  const navigate = useNavigate();
  const location = useLocation();
  const pathname = workspace ? organizationModuleRoute(location, workspace) ?? requested : requested;
  const organizationPage = !workspace && ui?.resolved.report.state.workspaceId === "" ? organizationModuleRoute(location) : undefined;
  const row = ui?.resolved.pages.find(item => item.node.visible && item.node.props.path === (organizationPage ?? pathname));
  const source = row?.source;
  const open = ui?.open;
  const subscribe = useCallback((notify: () => void) => source && open ? open(source, notify) : () => {}, [source, open]);
  const updating = useSyncExternalStore(subscribe, () => !!source && !!ui?.waiting(source));
  if (!organizationPage && !/^\/workspace\/[^/]+\/modules(?:\/|$)/.test(pathname)) return null;
  if (!ui || !row || ui.resolved.report.state.workspaceId !== (workspace ?? "")) return {
    title: "App page",
    content: <div className="flex flex-col items-start gap-3 p-6">
      <p role="status">This page is unavailable in the current app and workspace.</p>
      <Button variant="outline" onClick={() => navigate(workspace ? workspaceSessionRoute(workspace) : "/session")}>Back to chat</Button>
    </div>,
  };
  if (ui.invalidItemLink) return {
    title: row.item.label,
    content: <div className="flex flex-col items-start gap-3 p-6">
      <p role="status">This link is unavailable. Check your organization and access.</p>
      <PublicPart path="app.workspace.memberLink.back" value={{ label: "Open list" }}>
        {({ label }) => <Button variant="outline" onClick={() => navigate(row.node.props.path)}>{label}</Button>}
      </PublicPart>
    </div>,
  };
  const Page = row.item.render;
  return {
    title: row.item.label,
    content: <>
      {updating && <ExtensionUpdate ui={ui} source={row.source} inPage />}
      <div className="min-h-0 flex-1 overflow-y-auto" data-source-page={row.node.id} data-public-ui={row.node.id}>
        <SourceBoundary key={ui.instance + row.node.id + versionOf(ui, row.source)}>
          <Page {...ui.props(row.source, row.node.id)} />
        </SourceBoundary>
      </div>
    </>,
  };
}
