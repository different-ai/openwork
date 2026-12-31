/** @jsxImportSource react */
import { useRef, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, Compass, FileText, Link2, Package, Plug, Plus, RefreshCw, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/i18n";
import { libraryCategory, PublicPart } from "@openwork/ui/modules";
import { extensionFilterLabel, libraryInventoryFilters, type ExtensionInventoryFilter } from "../extension-taxonomy";
import type { LibraryAddKind } from "../library";
import { SettingsListSearchInput } from "../settings-list";

export function LibraryCategories(props: {
  filter: ExtensionInventoryFilter;
  models: boolean;
  onFilter: (filter: ExtensionInventoryFilter) => void;
  guided?: boolean;
}) {
  return (
    <PublicPart path="library.toolbar.categories" value={{ category: props.filter, models: props.models }}>
      {libraryInventoryFilters({ models: props.models }).map(category => (
        <PublicPart key={category} path="library.toolbar.categories.item" value={{
          category, label: extensionFilterLabel(category), selected: props.filter === category, guided: Boolean(props.guided), invoke: () => props.onFilter(category),
        }}>
          {libraryCategory}
        </PublicPart>
      ))}
    </PublicPart>
  );
}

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
  onManageModels?: () => void;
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
  const action = props.filter === "model" && props.onManageModels ? "model"
    : props.filter === "skill" ? "skill" : props.filter === "plugin" ? "plugin" : "connection";
  const options = [
    { kind: "connection", label: t(props.restricted ? "extensions.discover_more" : "extensions.add_connector_short"), icon: Plug },
    { kind: "skill", label: t("extensions.add_skill_short"), icon: FileText },
    { kind: "plugin", label: t("extensions.add_plugin"), icon: Package },
    { kind: "mcp", label: t("extensions.add_custom_connector"), icon: Link2 },
  ] as const;
  const choose = (kind: LibraryAddKind) => kind === "connection" ? props.onBrowse() : props.onAdd(kind);
  const browseOnly = props.restricted && action === "connection";
  const primaryAction = options.find(item => item.kind === action) ?? options[0];
  const needsCreate = action === "skill" || action === "plugin";
  const disabled = Boolean(props.disabledReason);
  return (
    <PublicPart path="library.toolbar" value={{ category: props.filter, browsing: props.browsing, guided: true }}>
      <div className="@container sticky top-0 z-10 before:absolute before:inset-x-0 before:bottom-full before:h-5 before:bg-background mb-3 bg-background pb-3 pt-1" data-library-toolbar>
        <div className="flex flex-wrap items-center gap-2.5">
          {props.browsing && (
            <PublicPart path="library.toolbar.back" value={{ label: t("extensions.back_to_library"), Icon: ArrowLeft }}>
              {({ label, Icon }) => (
                <Button size="sm" variant="ghost" className="-ml-2 px-2 text-dls-secondary" onClick={back}>
                  <Icon strokeWidth={1.5} />{label}
                </Button>
              )}
            </PublicPart>
          )}
          <div className="min-w-0 basis-full @xl:flex-1">
            <PublicPart path="library.toolbar.search" value={{ placeholder: label, browsing: props.browsing, searching: Boolean(props.query.trim()) }}>
              {({ placeholder }) => (
                <SettingsListSearchInput key={props.browsing ? "catalog" : "library"} autoFocus={props.browsing} type="search" containerClassName="h-8 rounded-lg border-transparent bg-dls-hover shadow-none hover:bg-dls-hover focus-within:border-border focus-within:bg-background"
                  placeholder={placeholder} aria-label={placeholder} value={props.query} onChange={event => props.onSearch(event.currentTarget.value)}
                  onKeyDown={event => {
                    if (props.browsing && event.key === "Escape" && !props.query && !event.nativeEvent.isComposing) back();
                  }} />
              )}
            </PublicPart>
          </div>
          {props.warning}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {!props.browsing && (
            <div role="group" aria-label={t("extensions.filters_label")} className="flex max-w-full flex-wrap items-center rounded-lg bg-dls-hover p-0.5">
              <LibraryCategories guided filter={props.filter} models={props.models} onFilter={props.onFilter} />
            </div>
          )}
          {!props.browsing && (props.needsSignIn > 0 || props.onlyNeedsSignIn) && (
            <PublicPart path="library.toolbar.needsSignIn" value={{ label: t("extensions.filter_needs_sign_in"), count: props.needsSignIn, selected: props.onlyNeedsSignIn, invoke: props.toggleSignIn }}>
              {({ label, count, selected, invoke }) => (
                <Button size="xs" variant={selected ? "secondary" : "ghost"} className="gap-1.5" aria-pressed={selected} onClick={invoke} data-testid="library-needs-sign-in-filter">
                  <span className="size-1.5 rounded-full bg-amber-9" aria-hidden="true" />{label} {count}
                </Button>
              )}
            </PublicPart>
          )}
          {props.browsing ? !props.restricted && (
            <PublicPart path="library.toolbar.add" value={{ kind: "mcp", label: t("extensions.add_custom_connector"), Icon: Link2, disabled, browseOnly: false }}>
              {({ label, Icon }) => (
                <Button variant="outline" size="sm" className="rounded-lg" disabled={disabled} title={props.disabledReason} onClick={() => choose("mcp")}>
                  <Icon strokeWidth={1.5} />{label}
                </Button>
              )}
            </PublicPart>
          ) : (
            <div className="ml-auto inline-flex shrink-0 items-stretch" role="group" aria-label={t("extensions.library_actions")}>
              {action === "model" ? (
                <PublicPart path="library.toolbar.manageModels" value={{ label: t("extensions.manage_providers"), Icon: Settings2 }}>
                  {({ label, Icon }) => (
                    <Button ref={focusTrigger} size="sm" className="rounded-l-lg rounded-r-none border-0 pr-2.5 text-[13px]" onClick={props.onManageModels}>
                      <Icon strokeWidth={1.5} />{label}
                    </Button>
                  )}
                </PublicPart>
              ) : (
              <PublicPart path="library.toolbar.add" value={{ kind: action, label: primaryAction.label, Icon: browseOnly ? Compass : Plus, disabled: needsCreate && disabled, browseOnly }}>
                {({ label, Icon, disabled }) => (
                  <Button ref={focusTrigger} size="sm" className="rounded-l-lg rounded-r-none border-0 pr-2.5 text-[13px]" disabled={disabled}
                    title={needsCreate ? props.disabledReason : undefined} onClick={() => choose(action)}>
                    <Icon strokeWidth={1.5} />{label}
                  </Button>
                )}
              </PublicPart>
              )}
              <DropdownMenu>
                <PublicPart path="library.toolbar.more" value={{ label: t("extensions.more_library_actions"), Icon: ChevronDown, restricted: props.restricted }}>
                  {({ label, Icon }) => (
                    <DropdownMenuTrigger render={<Button size="icon-sm" className="w-7 rounded-l-none rounded-r-lg border-0 border-l border-background/25" aria-label={label} />}>
                      <Icon strokeWidth={1.5} className="size-3.5" />
                    </DropdownMenuTrigger>
                  )}
                </PublicPart>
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
      </div>
    </PublicPart>
  );
}
