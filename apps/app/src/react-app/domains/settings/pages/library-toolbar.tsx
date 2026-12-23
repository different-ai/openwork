/** @jsxImportSource react */
import { useRef, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, Compass, FileText, Link2, Package, Plug, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/i18n";
import { extensionFilterLabel, libraryInventoryFilters, type ExtensionInventoryFilter } from "../extension-taxonomy";
import type { LibraryAddKind } from "../library";
import { SettingsListSearchInput } from "../settings-list";

export function LibraryToolbar(props: {
  filter: ExtensionInventoryFilter;
  models: boolean;
  onFilter: (filter: ExtensionInventoryFilter) => void;
  needsSignIn: number;
  onlyNeedsSignIn: boolean;
  toggleSignIn: () => void;
  browsing: boolean;
  restricted: boolean;
  query: string;
  onSearch: (query: string) => void;
  onAdd: (kind: LibraryAddKind) => void;
  onBrowse: () => void;
  onBack: () => void;
  onRefresh?: () => void;
  busy: boolean;
  disabledReason?: string;
  warning: ReactNode;
}) {
  const returnFocus = useRef(false);
  const back = () => {
    returnFocus.current = true;
    props.onBack();
  };
  const focusTrigger = (node: HTMLButtonElement | null) => {
    if (node && returnFocus.current) {
      returnFocus.current = false;
      node.focus();
    }
  };
  const label = props.browsing ? t("extensions.connector_catalog_filter") : t("extensions.search_library");
  const action = props.filter === "skill" ? "skill" : props.filter === "plugin" ? "plugin" : "connection";
  const options = [
    { kind: "connection", label: t(props.restricted ? "extensions.discover_more" : "extensions.add_connector_short"), icon: Plug },
    { kind: "skill", label: t("extensions.add_skill"), icon: FileText },
    { kind: "plugin", label: t("extensions.create_plugin_title"), icon: Package },
    { kind: "mcp", label: t("extensions.add_custom_connector"), icon: Link2 },
  ] as const;
  const choose = (kind: LibraryAddKind) => kind === "connection" ? props.onBrowse() : props.onAdd(kind);
  const browseOnly = props.restricted && action === "connection";
  const primaryAction = options.find(item => item.kind === action) ?? options[0];
  return (
    <div className="@container mb-6" data-library-toolbar>
      <div className="flex flex-wrap items-center gap-2.5">
        {props.browsing && <Button size="sm" variant="ghost" className="-ml-2 px-2 text-dls-secondary" onClick={back}>
          <ArrowLeft strokeWidth={1.5} />{t("extensions.back_to_library")}
        </Button>}
        <div className="min-w-0 basis-full @xl:flex-1">
          <SettingsListSearchInput key={props.browsing ? "catalog" : "library"} autoFocus={props.browsing} type="search" containerClassName="h-8 rounded-lg border-transparent bg-dls-hover shadow-none hover:bg-dls-hover focus-within:border-border focus-within:bg-background"
            placeholder={label} aria-label={label} value={props.query} onChange={event => props.onSearch(event.currentTarget.value)}
            onKeyDown={event => {
              if (props.browsing && event.key === "Escape" && !props.query && !event.nativeEvent.isComposing) back();
            }} />
        </div>
        {!props.browsing && (
          <div role="group" aria-label={t("extensions.filters_label")} className="order-last flex max-w-full flex-wrap items-center rounded-lg bg-dls-hover p-0.5 @3xl:order-none">
            {libraryInventoryFilters({ models: props.models }).map(filter => (
              <button key={filter} type="button" aria-pressed={props.filter === filter}
                onClick={() => props.onFilter(filter)}
                className="h-7 rounded-md px-2.5 text-xs text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-sm motion-reduce:transition-none">
                {extensionFilterLabel(filter)}
              </button>
            ))}
          </div>
        )}
        {props.warning}
        {props.browsing ? !props.restricted && (
          <Button variant="outline" size="sm" className="rounded-lg" disabled={Boolean(props.disabledReason)} title={props.disabledReason} onClick={() => choose("mcp")}>
            <Link2 strokeWidth={1.5} />{t("extensions.add_custom_connector")}
          </Button>
        ) : (
          <div className="ml-auto inline-flex shrink-0 items-stretch" role="group" aria-label={t("extensions.library_actions")}>
            <Button ref={focusTrigger} size="sm" className="rounded-l-lg rounded-r-none border-0 pr-2.5 text-[13px]" disabled={action !== "connection" && Boolean(props.disabledReason)}
              title={action === "connection" ? undefined : props.disabledReason} onClick={() => choose(action)}>
              {browseOnly ? <Compass strokeWidth={1.5} /> : <Plus strokeWidth={1.5} />}{primaryAction.label}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="icon-sm" className="w-7 rounded-l-none rounded-r-lg border-0 border-l border-background/25" aria-label={t("extensions.more_library_actions")} />}>
                <ChevronDown strokeWidth={1.5} className="size-3.5" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-52">
                {options.filter(item => item.kind !== action && !(item.kind === "mcp" && props.restricted)).map(item => (
                  <DropdownMenuItem key={item.kind} disabled={item.kind !== "connection" && Boolean(props.disabledReason)} onClick={() => choose(item.kind)}>
                    <item.icon strokeWidth={1.5} />{item.label}
                  </DropdownMenuItem>
                ))}
                {props.onRefresh && <><DropdownMenuSeparator /><DropdownMenuItem disabled={props.busy} onClick={props.onRefresh}><RefreshCw strokeWidth={1.5} />{t("common.refresh")}</DropdownMenuItem></>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
      {!props.browsing && (props.needsSignIn > 0 || props.onlyNeedsSignIn) && (
        <Button size="xs" variant={props.onlyNeedsSignIn ? "secondary" : "ghost"} className="mt-2 gap-1.5" aria-pressed={props.onlyNeedsSignIn} onClick={props.toggleSignIn} data-testid="library-needs-sign-in-filter">
          <span className="size-1.5 rounded-full bg-amber-9" aria-hidden="true" />{t("extensions.filter_needs_sign_in")} {props.needsSignIn}
        </Button>
      )}
    </div>
  );
}
