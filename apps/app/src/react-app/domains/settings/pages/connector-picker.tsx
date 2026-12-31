/** @jsxImportSource react */
import { useRef, type ReactNode } from "react";
import { Link2 } from "lucide-react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PublicPart } from "@openwork/ui/modules";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { SettingsListSearchInput } from "../settings-list";

export function ConnectorTabs(props: { cloud: boolean; busy?: boolean; onChange: (cloud: boolean) => void }) {
  return (
    <PublicPart path="library.connector.tabs" value={{ label: t("extensions.connector_location"), cloud: props.cloud }}>
      {({ label }) => (
        <Tabs value={props.cloud ? "cloud" : "computer"} onValueChange={value => props.onChange(value === "cloud")}>
          <TabsList aria-label={label} className="h-9! w-full max-w-72 rounded-lg bg-secondary p-0.5">
            {(["computer", "cloud"] as const).map(scope => (
              <PublicPart key={scope} path="library.connector.scope" value={{ scope, label: t(scope === "cloud" ? "extensions.connector_cloud_title" : "extensions.access_computer") }}>
                {({ label }) => <TabsTrigger value={scope} disabled={props.busy} className="data-active:shadow-sm">{label}</TabsTrigger>}
              </PublicPart>
            ))}
          </TabsList>
        </Tabs>
      )}
    </PublicPart>
  );
}

export function ConnectorPicker(props: {
  query: string;
  onSearch: (value: string) => void;
  onClose: () => void;
  onCustom?: () => void;
  onLocal?: () => void;
  disabledReason?: string;
  children: ReactNode;
}) {
  const results = useRef<HTMLDivElement>(null);
  return (
    <PublicPart path="library.connector.dialog" value={{ step: "connector", busy: false }}>
      <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
        <DialogContent className="flex h-[min(640px,85dvh)] flex-col gap-0 p-0 lg:max-w-lg lg:rounded-2xl"
          aria-describedby={undefined}>
          <div className="border-b border-border/60 px-5 pt-5 pb-3">
            <PublicPart path="library.connector.heading" value={{ title: t("extensions.connector_catalog_title"), step: "connector" }}>
              {({ title }) => <DialogTitle className="pe-10 text-base font-semibold">{title}</DialogTitle>}
            </PublicPart>
            {props.onLocal && <div className="mt-4"><ConnectorTabs cloud onChange={cloud => { if (!cloud) props.onLocal?.(); }} /></div>}
            <PublicPart path="library.toolbar.search" value={{ placeholder: t("extensions.connector_catalog_filter"), browsing: true, searching: Boolean(props.query.trim()) }}>
              {({ placeholder }) => (
                <SettingsListSearchInput type="search" containerClassName="mt-4 h-9 rounded-lg"
                  aria-label={placeholder} placeholder={placeholder} value={props.query}
                  onChange={event => {
                    if (results.current) results.current.scrollTop = 0;
                    props.onSearch(event.currentTarget.value);
                  }} />
              )}
            </PublicPart>
          </div>
          <div ref={results} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5">
            {props.children}
          </div>
          {props.onCustom && (
            <PublicPart path="library.toolbar.add" value={{ kind: "mcp", label: t("extensions.add_custom_connector"), Icon: Link2, disabled: Boolean(props.disabledReason), browseOnly: false }}>
              {({ label, Icon, disabled }) => (
                <div className="border-t border-border/60 px-3 py-2">
                  <Button size="sm" variant="ghost" disabled={disabled} title={props.disabledReason} onClick={props.onCustom}>
                    <Icon strokeWidth={1.5} />{label}
                  </Button>
                </div>
              )}
            </PublicPart>
          )}
        </DialogContent>
      </Dialog>
    </PublicPart>
  );
}
