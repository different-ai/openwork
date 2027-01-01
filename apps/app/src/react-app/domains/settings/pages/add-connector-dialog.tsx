/** @jsxImportSource react */
import { useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Loader2, Monitor, MonitorSmartphone, Plus } from "lucide-react";

import { PublicPart, useLayoutProtection } from "@openwork/ui/modules";
import type { McpDirectoryInfo } from "@/app/constants";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n";
import { resolveExtensionIconUrl } from "@/react-app/design-system/extension-icon-src";
import { IconImage } from "@/react-app/design-system/icon-image";
import { CloudSignInEmptyState } from "@/react-app/design-system/cloud-sign-in-empty-state";
import { CUSTOM_CONNECTOR } from "@/react-app/kernel/connector-setup";
import { SettingsListSearchInput } from "../settings-list";
import { ConnectorTabs } from "./connector-picker";

type Choice = { id: string; name: string; entry?: McpDirectoryInfo };

function ConnectorMark({ entry }: { entry?: McpDirectoryInfo }) {
  return (
    <PublicPart path="library.connector.mark" value={{ custom: !entry }}>
      <span aria-hidden="true" className={`flex size-6 shrink-0 items-center justify-center rounded-md${entry ? " dark:bg-white" : ""}`}>
        {entry
          ? <IconImage src={resolveExtensionIconUrl({ iconSrc: entry.iconSrc, iconSlug: entry.iconSlug, serviceUrl: entry.url })} size={18} fallback={<Plus size={16} />} />
          : <Plus className="size-4 text-muted-foreground" strokeWidth={1.5} />}
      </span>
    </PublicPart>
  );
}

export function AddConnector(props: {
  connectors: readonly McpDirectoryInfo[];
  onClose: () => void;
  onEverywhere: (connector?: string) => void;
  onCloud?: () => void;
  onThisComputer: (entry: McpDirectoryInfo) => Promise<string | null>;
  onCustom: () => void;
}) {
  const [query, setQuery] = useState("");
  const [cloud, setCloud] = useState(false);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutProtection(busy);
  const needle = query.trim().toLowerCase();
  const matches = props.connectors
    .map((entry): Choice => ({ id: entry.serverName ?? entry.name, name: entry.name, entry }))
    .filter((item) => `${item.name} ${item.entry?.description ?? ""}`.toLowerCase().includes(needle));
  const custom: Choice = { id: CUSTOM_CONNECTOR, name: t("extensions.custom_connector") };
  const pick = (next: Choice | null) => {
    setChoice(next);
    setError(null);
    requestAnimationFrame(() => title.current?.focus({ preventScroll: true }));
  };
  const addHere = async () => {
    if (!choice || busy) return;
    if (!choice.entry) return props.onCustom();
    setBusy(true);
    setError(null);
    const failure = await props.onThisComputer(choice.entry);
    setBusy(false);
    if (failure === null) props.onClose();
    else setError(failure);
  };

  return (
    <PublicPart path="library.connector.dialog" value={{ step: choice ? "destination" : "connector", busy }}>
    <Dialog open onOpenChange={(open) => { if (!open && !busy) props.onClose(); }}>
      <DialogContent aria-describedby={undefined} showCloseButton={!busy} className="flex max-h-[min(640px,90dvh)] flex-col overflow-hidden sm:max-w-lg" data-testid="add-connector">
        <DialogHeader className="pr-8">
          <div className="flex items-center gap-1">
            {choice ? (
              <PublicPart path="library.connector.back" value={{ label: t("common.back"), Icon: ArrowLeft, disabled: busy }}>
                {({ label, Icon, disabled }) => <Button variant="ghost" size="icon-sm" className="-ms-2" disabled={disabled} aria-label={label} onClick={() => pick(null)}><Icon /></Button>}
              </PublicPart>
            ) : null}
            <PublicPart path="library.connector.heading" value={{ title: t("extensions.add_connector_title"), step: choice ? "destination" : "connector" }}>
              {(part) => <DialogTitle ref={title} tabIndex={-1} className="outline-none">{part.title}</DialogTitle>}
            </PublicPart>
          </div>
        </DialogHeader>
        <ConnectorTabs cloud={cloud} busy={busy} onChange={next => {
          if (next && props.onCloud) return props.onCloud();
          setCloud(next);
          setError(null);
        }} />
        {cloud ? (
          <div className="min-h-0 overflow-y-auto">
            <PublicPart path="library.connector.destination" value={{ place: "account", Icon: MonitorSmartphone, disabled: busy }}>
              {({ Icon, disabled }) => (
                <CloudSignInEmptyState
                  compact
                  icon={choice?.entry ? <ConnectorMark entry={choice.entry} /> : <Icon aria-hidden="true" />}
                  title={choice?.entry ? t("extensions.connector_cloud_named", { name: choice.name }) : t("extensions.connector_cloud_custom")}
                  description={t("extensions.connector_cloud_sign_in")}
                  disabled={disabled}
                  onSignIn={() => props.onEverywhere(choice?.id)}
                />
              )}
            </PublicPart>
          </div>
        ) : choice ? (
          <div className="min-h-0 overflow-y-auto">
            <PublicPart path="library.connector.destination" value={{ place: "computer", Icon: Monitor, disabled: busy }}>
              {({ Icon, disabled }) => (
                <div className="flex flex-col items-center gap-3 py-3 text-center">
                  <ConnectorMark entry={choice.entry} />
                  <p className="font-medium">{choice.name}</p>
                  <p className="text-sm text-muted-foreground">{choice.entry?.description}</p>
                  <Button type="button" disabled={disabled} onClick={() => void addHere()}>
                    <Icon aria-hidden="true" strokeWidth={1.5} />{t("extensions.connector_add_here")}
                  </Button>
                  <p className="text-xs text-muted-foreground">{t("extensions.connector_this_computer_detail")}</p>
                </div>
              )}
            </PublicPart>
            {busy ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
                {t("extensions.connector_adding", { name: choice.name })}
              </p>
            ) : null}
            {error ? <p role="alert" className="text-sm text-red-11">{error}</p> : null}
          </div>
        ) : (
          <>
            <PublicPart path="library.connector.search" value={{ placeholder: t("extensions.connector_catalog_filter") }}>
              {({ placeholder }) => (
                <SettingsListSearchInput autoFocus type="search" placeholder={placeholder} aria-label={placeholder} value={query}
                  onChange={(event) => setQuery(event.currentTarget.value)} />
              )}
            </PublicPart>
            <div className="-mx-2 min-h-0 overflow-y-auto">
              {[...matches, custom].map((item) => (
                <PublicPart key={item.id} path="library.connector.choice" value={{ custom: !item.entry }}>
                  <button type="button" data-connector={item.id} onClick={() => item.entry ? pick(item) : props.onCustom()}
                    className="flex h-11 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors duration-150 hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
                    <ConnectorMark entry={item.entry} />
                    <span className="shrink-0 text-sm font-medium">{item.name}</span>
                    <span className="min-w-0 flex-1 truncate text-right text-xs text-muted-foreground">{item.entry?.description}</span>
                    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                  </button>
                </PublicPart>
              ))}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
    </PublicPart>
  );
}
