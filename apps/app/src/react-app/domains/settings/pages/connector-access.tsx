/** @jsxImportSource react */
import { ChevronDown, Globe, Laptop, UserRound, UsersRound, X } from "lucide-react";
import type { ReactNode } from "react";

import { PublicPart } from "@openwork/ui/modules";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { t } from "@/i18n";
import { isLibraryAudienceShared, libraryAudienceName, type LibraryAudience } from "../library-sharing";

export type ConnectorPlace = "computer" | "me" | "shared" | "everyone";

const icons = { computer: Laptop, me: UserRound, shared: UsersRound, everyone: Globe };

export function connectorPlace(audience: LibraryAudience | null): ConnectorPlace {
  if (!audience) return "computer";
  if (audience.orgWide) return "everyone";
  return isLibraryAudienceShared(audience) ? "shared" : "me";
}

function placeLabel(audience: LibraryAudience | null) {
  const place = connectorPlace(audience);
  if (place === "computer") return t("extensions.access_computer");
  if (place === "me") return t("extensions.access_me");
  if (place === "everyone") return t("extensions.access_everyone_short");
  return audience ? libraryAudienceName(audience) : "";
}

export function ConnectorAccessLabel({ audience }: { audience: LibraryAudience | null }) {
  const place = connectorPlace(audience);
  return (
    <PublicPart path="library.connector.access" value={{ place, label: placeLabel(audience), Icon: icons[place] }}>
      {({ label, Icon }) => (
        <span data-connector-access={place} title={t("extensions.access_computer_only")} className="inline-flex h-7 items-center gap-1.5 pe-7 ps-2 text-xs text-muted-foreground">
          <Icon aria-hidden="true" className="size-3.5" strokeWidth={1.5} />{label}
        </span>
      )}
    </PublicPart>
  );
}

export function ConnectorAccessMenu({ name, audience, places, organization, busy, bulk = false, onPick }: {
  name: string;
  audience?: LibraryAudience | null;
  places: readonly ConnectorPlace[];
  organization: string;
  busy: boolean;
  bulk?: boolean;
  onPick: (place: ConnectorPlace) => void;
}) {
  const current = audience === undefined ? null : connectorPlace(audience);
  const labels: Record<ConnectorPlace, string> = {
    computer: t("extensions.access_computer"),
    me: t("extensions.access_me"),
    shared: t("extensions.access_people"),
    everyone: t("extensions.access_everyone", { org: organization }),
  };
  const Mark = icons[current ?? "shared"];
  const label = busy ? t("extensions.access_updating") : audience === undefined ? t("extensions.access_change") : placeLabel(audience);
  return (
    <DropdownMenu>
      <PublicPart path="library.connector.access.trigger" value={{ label, Icon: Mark, disabled: busy }}>
        {({ label: text, Icon, disabled }) => (
          <DropdownMenuTrigger disabled={disabled} render={(
            <Button variant={bulk ? "default" : "ghost"} size="sm" className={`max-w-48 gap-1.5 rounded-lg ${bulk ? "" : "font-normal"}`}
              aria-label={t("extensions.access_label", { name, access: text })} data-connector-access={current ?? "bulk"}>
              {bulk ? null : <Icon aria-hidden="true" className="size-3.5" strokeWidth={1.5} />}
              <span className="truncate">{text}</span>
              <ChevronDown aria-hidden="true" className="size-3.5 opacity-60" strokeWidth={1.5} />
            </Button>
          )} />
        )}
      </PublicPart>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuGroup>
          {places.map((place) => (
            <PublicPart key={place} path="library.connector.access.option" value={{ place, label: labels[place], Icon: icons[place], selected: place === current }}>
              {({ label: text, Icon, selected }) => (
                <DropdownMenuCheckboxItem checked={selected} closeOnClick onClick={() => { if (!selected || place === "shared") onPick(place); }}>
                  <Icon aria-hidden="true" className="size-4" strokeWidth={1.5} />
                  <span className="min-w-0">
                    <span className="block truncate">{text}</span>
                    {place === "me" ? <span className="block text-xs text-muted-foreground">{t("extensions.access_me_detail")}</span> : null}
                  </span>
                </DropdownMenuCheckboxItem>
              )}
            </PublicPart>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ConnectorSelectRow({ name, selected, active, disabled, onToggle, children }: {
  name: string;
  selected: boolean;
  active: boolean;
  disabled: boolean;
  onToggle: (selected: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className={`group/select relative ${selected ? "bg-muted/60" : ""}`} data-connector-selected={selected || undefined}>
      {children}
      <PublicPart path="library.connector.access.select" value={{ selected, disabled }}>
        <span className={`absolute inset-y-0 start-0 my-auto flex size-8 items-center justify-center rounded-lg bg-muted transition-opacity focus-within:opacity-100 group-hover/select:opacity-100 pointer-coarse:opacity-100 ${active ? "opacity-100" : "opacity-0"}`}>
          <Checkbox aria-label={t("extensions.access_select", { name })} checked={selected} disabled={disabled} onCheckedChange={(checked) => onToggle(checked === true)} />
        </span>
      </PublicPart>
    </div>
  );
}

export function ConnectorAccessBar({ count, busy, onClear, children }: { count: number; busy: boolean; onClear: () => void; children: ReactNode }) {
  return (
    <PublicPart path="library.connector.access.bar" value={{ count, busy }}>
      <div className="pointer-events-none sticky bottom-5 z-20 mt-4 flex justify-center">
        <div role="toolbar" aria-label={t("extensions.access_change")} data-testid="connector-access-bar"
          className="pointer-events-auto flex items-center gap-3 rounded-2xl bg-popover py-2 pe-2 ps-4 text-sm shadow-lg ring-1 ring-foreground/10">
          <span aria-live="polite">{t("extensions.access_selected", { count: String(count) })}</span>
          {children}
          <PublicPart path="library.connector.access.clear" value={{ label: t("extensions.access_clear"), Icon: X, disabled: busy }}>
            {({ label, Icon, disabled }) => <Button variant="ghost" size="icon-sm" aria-label={label} disabled={disabled} onClick={onClear}><Icon /></Button>}
          </PublicPart>
        </div>
      </div>
    </PublicPart>
  );
}

export function ConnectorLocalDialog({ name, audience, onCancel, onConfirm }: { name: string; audience: LibraryAudience; onCancel: () => void; onConfirm: () => void }) {
  return (
    <PublicPart path="library.connector.access.confirm" value={{ shared: isLibraryAudienceShared(audience) }}>
      <AlertDialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
        <AlertDialogContent data-testid="connector-local-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("extensions.access_local_title", { name })}</AlertDialogTitle>
            <AlertDialogDescription>
              {isLibraryAudienceShared(audience) ? t("extensions.access_local_shared", { audience: libraryAudienceName(audience) }) : t("extensions.access_local_detail")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <PublicPart path="library.connector.access.confirm.cancel" value={{ label: t("common.cancel") }}>
              {({ label }) => <AlertDialogCancel variant="outline">{label}</AlertDialogCancel>}
            </PublicPart>
            <PublicPart path="library.connector.access.confirm.submit" value={{ label: t("extensions.access_local_confirm") }}>
              {({ label }) => <AlertDialogAction variant="destructive" onClick={onConfirm}>{label}</AlertDialogAction>}
            </PublicPart>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PublicPart>
  );
}
