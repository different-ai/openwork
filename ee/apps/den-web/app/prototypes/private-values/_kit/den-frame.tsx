"use client";

import {
  ArrowDownUp, BarChart3, Box, ChevronRight, Compass, FileText, House, KeyRound,
  Laptop, Layers, MessageCircle, Plug, ScrollText, Search, ShieldCheck, SlidersHorizontal,
  SquareTerminal, User, Users,
} from "lucide-react";
import { useId, useState } from "react";

import { DenBrandMark } from "../../../(den)/_components/ui/brand-mark";
import { DenButton } from "../../../(den)/_components/ui/button";
import { DASHBOARD_PAGE_CLASS } from "../../../(den)/_components/ui/dashboard-styles";
import { DenPageHeader } from "../../../(den)/_components/ui/page-header";
import { DenStickyActionBar } from "../../../(den)/_components/ui/sticky-action-bar";
import { UnderlineTabs, type TabItem } from "../../../(den)/_components/ui/tabs";
import { SavedUndoLine, SettingRow } from "../../../(den)/dashboard/_components/scoped-setting";
import { Stage } from "./case-layout";
import type { DenFrameProps } from "./contracts";

const NAV_SECTIONS = [
  { label: "Work", items: [["Home", House]] },
  { label: "Manage", items: [["Plugins", Box], ["Connectors", Plug], ["AI Gateway", Layers], ["Computers", Laptop], ["Workbot", MessageCircle]] },
  { label: "Observability", items: [["Analytics", BarChart3], ["Audit logs", ScrollText]] },
  { label: "Organization", items: [["Members", User], ["Teams", Users], ["Roles", ShieldCheck], ["Settings", SlidersHorizontal]] },
] as const;

const SCOPE_TABS: readonly TabItem<string>[] = [
  { value: "Members", label: "Members", icon: Users },
  { value: "Agents", label: "Agents", icon: SquareTerminal },
  { value: "Browser", label: "Browser", icon: Compass },
  { value: "Private values", label: "Private values", icon: KeyRound },
];

function DashboardSidebar({ activeNav }: { activeNav: string }) {
  return (
    <aside className="flex w-14 shrink-0 flex-col border-r border-[var(--den-shell-line)] bg-[var(--den-shell-sidebar)] @min-[680px]:w-44 @min-[960px]:w-[248px]">
      <div className="flex h-[52px] shrink-0 items-center justify-center border-b border-[var(--den-shell-line)] @min-[680px]:justify-start @min-[680px]:px-4">
        <DenBrandMark name="OpenWork" iconUrl="/openwork-mark.svg" className="size-8 !border-0 !bg-transparent" imageClassName="size-8 object-contain" />
      </div>
      <nav aria-label="Dashboard" className="min-w-0 flex-1 space-y-3 px-2 py-4 @min-[680px]:px-3">
        {NAV_SECTIONS.map(({ label, items }) => (
          <div key={label}>
            <p className="sr-only px-3 pb-1 text-[11px] font-medium text-[var(--dls-text-secondary)] @min-[680px]:not-sr-only">{label}</p>
            <div className="space-y-0.5">
              {items.map(([name, Icon]) => {
                const selected = name === activeNav;
                return (
                  <div key={name} title={name} aria-current={selected ? "page" : undefined}
                    className={`flex min-w-0 items-center justify-center gap-3 rounded-xl py-1.5 text-[13px] tracking-[-0.1px] @min-[680px]:justify-start @min-[680px]:px-3 ${selected
                      ? "bg-[var(--den-shell-nav-selected)] text-[color:var(--den-shell-nav-selected-ink)] [font-weight:var(--den-shell-nav-selected-weight)]"
                      : "text-[var(--dls-text-secondary)]"}`}>
                    <Icon className="size-4 shrink-0" strokeWidth={1.8} aria-hidden />
                    <span className="sr-only @min-[680px]:not-sr-only @min-[680px]:truncate">{name}</span>
                    {name === "Settings" ? <ChevronRight className="ml-auto hidden size-3.5 shrink-0 @min-[680px]:block" aria-hidden /> : null}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
      <div className="shrink-0 p-2 @min-[680px]:p-3">
        <div className="flex items-center gap-3 rounded-xl py-2 @min-[680px]:px-2">
          <span aria-hidden className="mx-auto flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--dls-accent)] text-xs font-semibold text-[var(--dls-surface)] @min-[680px]:mx-0 @min-[680px]:size-9">A</span>
          <div className="sr-only min-w-0 flex-1 @min-[680px]:not-sr-only">
            <p className="truncate text-[13px] font-medium">Acme</p>
            <p className="truncate text-[12px] text-[var(--dls-text-secondary)]">Admin</p>
          </div>
          <ArrowDownUp className="hidden size-4 shrink-0 text-[var(--dls-text-secondary)] @min-[680px]:block" aria-hidden />
        </div>
      </div>
    </aside>
  );
}

export function DenFrame({
  scope, tab = "Private values", crumbs, children, dirty = false, dirtyLabel = "Unsaved changes", onSave, onDiscard, saved, onUndo,
}: DenFrameProps) {
  const everyone = scope === "everyone";
  const title = everyone ? "Everyone" : scope.team;
  const trail = crumbs ?? ["Members", "Teams", title];
  const tabs = SCOPE_TABS.some(({ value }) => value === tab) ? SCOPE_TABS : [...SCOPE_TABS, { value: tab, label: tab }];
  const activeNav = trail.includes("Audit logs") ? "Audit logs" : trail.includes("Teams") ? "Teams" : "Members";

  return (
    <div data-testid="prototype-den-frame" data-den-shell className="@container flex min-h-[540px] min-w-0 overflow-hidden rounded-2xl border border-[var(--dls-border)] bg-[var(--den-shell-canvas)] text-[var(--dls-text-primary)]">
      <DashboardSidebar activeNav={activeNav} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div aria-hidden className="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-[var(--den-shell-line)] bg-[var(--den-shell-topbar)] px-4 @min-[680px]:px-8">
          <div className="flex h-9 min-w-0 max-w-[420px] flex-1 items-center gap-2 rounded-lg border border-[var(--dls-border)] bg-[var(--dls-surface)] px-3 text-[13px] text-[var(--dls-text-secondary)]">
            <Search className="size-4 shrink-0" strokeWidth={1.8} />
            <span className="truncate">Search or jump to…</span>
            <kbd className="ml-auto hidden shrink-0 rounded-md border border-[var(--dls-border)] bg-[var(--dls-hover)] px-1.5 py-0.5 font-sans text-[11px] @min-[680px]:block">⌘K</kbd>
          </div>
          <span className="hidden shrink-0 items-center gap-1.5 px-3 py-1.5 text-[13px] text-[var(--dls-text-secondary)] @min-[680px]:flex"><FileText className="size-4" /> Docs</span>
        </div>
        <div className={`${DASHBOARD_PAGE_CLASS} flex flex-1 flex-col ${dirty ? "!pb-0" : ""}`}>
          <div className="mx-auto flex w-full max-w-[860px] flex-1 flex-col">
            {trail.length > 0 ? (
              <nav aria-label="Breadcrumb" className="mb-3">
                <ol className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[13px] text-[var(--dls-text-secondary)]">
                  {trail.map((part, index) => (
                    <li key={`${index}-${part}`} className="flex items-center gap-1.5" aria-current={index === trail.length - 1 ? "page" : undefined}>
                      {index > 0 ? <ChevronRight className="size-3.5 shrink-0 opacity-70" aria-hidden /> : null}
                      <span className={index === trail.length - 1 ? "font-medium text-[var(--dls-text-primary)]" : undefined}>{part}</span>
                    </li>
                  ))}
                </ol>
              </nav>
            ) : null}
            <DenPageHeader size="compact" title={title} state={everyone ? "42 members" : "14 members"} />
            <UnderlineTabs className="mt-5 [&_[role=tab]]:cursor-default" tabs={tabs} activeTab={tab} onChange={() => {}} />
            <div role="tabpanel" aria-label={tab} className="mt-5 flex min-w-0 flex-1 flex-col">
              {children}
              {!dirty && saved ? (
                <div className="mt-4 border-t border-[var(--dls-border)] pt-3">
                  <SavedUndoLine message={saved} onUndo={onUndo} />
                </div>
              ) : null}
            </div>
            {dirty ? (
              <div className="mt-auto">
                <DenStickyActionBar summary={dirtyLabel} testId="prototype-den-frame-save-bar">
                  <DenButton variant="ghost" size="sm" onClick={onDiscard} disabled={!onDiscard}>Discard</DenButton>
                  <DenButton variant="primary" size="sm" onClick={onSave} disabled={!onSave}>Save changes</DenButton>
                </DenStickyActionBar>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function PreviewRows({ changed = false }: { changed?: boolean }) {
  const id = useId();
  const rows = [
    ["Programs", changed ? "Don’t ask" : "Member decides"],
    ["Requests", changed ? "One chat at most" : "Member decides"],
    ["Browser fills", "Ask every time"],
  ];
  return (
    <div className="divide-y divide-[var(--dls-border)]">
      {rows.map(([label, value], index) => (
        <SettingRow key={label} label={label} labelId={`${id}-${index}`} flush>
          <span className="text-[13px] text-[var(--dls-text-secondary)]">{value}</span>
        </SettingRow>
      ))}
    </div>
  );
}

export function Preview() {
  const [mode, setMode] = useState<"dirty" | "saved" | "clean">("dirty");

  return (
    <div className="flex flex-col gap-6">
      <Stage label="Everyone">
        <DenFrame scope="everyone" tab="Private values"><PreviewRows /></DenFrame>
      </Stage>
      <Stage label="Engineering" hint={mode === "clean" ? <DenButton variant="ghost" size="xs" onClick={() => setMode("dirty")}>Replay changes</DenButton> : undefined}>
        <DenFrame scope={{ team: "Engineering" }} dirty={mode === "dirty"} dirtyLabel="2 changes"
          onSave={() => setMode("saved")} onDiscard={() => setMode("clean")}
          saved={mode === "saved" ? "Saved just now" : undefined} onUndo={() => setMode("clean")}>
          <PreviewRows changed={mode !== "clean"} />
        </DenFrame>
      </Stage>
      <Stage label="Custom breadcrumb">
        <DenFrame scope="everyone" crumbs={["Members", "Priya Nair", "Private values"]}><PreviewRows /></DenFrame>
      </Stage>
    </div>
  );
}
