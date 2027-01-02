import { useId, useState, type ComponentProps, type ReactNode } from "react";
import {
  ArrowLeft, ChevronDown, Cog, FolderLock, Gauge, HardDriveDownload, Keyboard, Lock,
  Monitor, Paintbrush, Puzzle, RefreshCcw, SlidersHorizontal, Terminal, UserCircle, Wrench, Zap,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuItem } from "@/components/ui/sidebar";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  LayoutSection,
  LayoutSectionItemDescription,
  LayoutSectionItemFootnote,
  LayoutSectionItemTitle,
  LayoutSectionTitle,
  LayoutStack,
} from "@/react-app/domains/settings/settings-layout";
import { SettingsContent, SettingsPanelTitle } from "@/react-app/domains/settings/shell/panel";

import { MEMBER_DIALS, MEMBER_DIAL_LABEL, SECRETS, type Dial, type MemberDial } from "../model";
import type { AskDialProps, GroupProps, OrganizationSetProps, SettingsFrameProps } from "./contracts";

export { LayoutSection, LayoutStack, LayoutSectionItemTitle, LayoutSectionItemDescription, LayoutSectionItemFootnote };

const NAV_GROUPS: Array<{ label?: string; items: Array<[string, LucideIcon]> }> = [
  { items: [["Settings", Cog]] },
  { label: "Workspace", items: [["Preferences", SlidersHorizontal], ["Permissions", FolderLock], ["Library", Puzzle], ["Import", HardDriveDownload], ["Advanced", Wrench]] },
  { label: "Global", items: [["AI Providers", Zap], ["Ollama", Cog], ["Appearance", Paintbrush], ["Keyboard shortcuts", Keyboard], ["Environment", Terminal], ["Computer use", Monitor], ["Updates", RefreshCcw]] },
  { label: "Cloud", items: [["Account", UserCircle], ["Usage", Gauge], ["Devices", Monitor]] },
];

const NAV_ROW = "flex h-8 w-full items-center gap-2 overflow-hidden rounded-md px-2.5 text-sm [&_svg]:size-4 [&_svg]:shrink-0";

export function SettingsFrame({ children, className }: SettingsFrameProps) {
  return (
    <section aria-label="Settings" className={cn("flex h-[min(44rem,80vh)] min-h-[520px] min-w-0 overflow-hidden rounded-[var(--dls-radius-lg)] border border-border bg-background", className)}>
      <nav aria-label="Settings sections" className="flex w-36 shrink-0 flex-col gap-px overflow-y-auto border-e border-sidebar-border bg-sidebar py-2 text-sidebar-foreground sm:w-48 lg:w-64">
        <SidebarGroup className="mb-2">
          <div className={NAV_ROW}><ArrowLeft aria-hidden /><span className="truncate">Back to app</span></div>
          <div className={NAV_ROW}><span className="truncate">This workspace</span><ChevronDown aria-hidden className="ml-auto" /></div>
        </SidebarGroup>
        {NAV_GROUPS.map(({ label, items }) => (
          <SidebarGroup key={label ?? "settings"}>
            {label ? <SidebarGroupLabel>{label}</SidebarGroupLabel> : null}
            <SidebarMenu>
              {items.map(([name, Icon]) => (
                <SidebarMenuItem key={name}>
                  <span aria-current={name === "Permissions" ? "page" : undefined} className={cn(NAV_ROW, name === "Permissions" ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground" : "text-sidebar-foreground/70")}>
                    <Icon aria-hidden strokeWidth={1.5} /><span className="truncate">{name}</span>
                  </span>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </nav>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-11 shrink-0 items-center border-b border-dls-border px-4 md:px-6">
          <span className="truncate text-[15px] font-semibold text-dls-text">Permissions</span>
        </header>
        <SettingsContent>
          <LayoutStack>
            <SettingsPanelTitle>Permissions</SettingsPanelTitle>
            {children}
          </LayoutStack>
        </SettingsContent>
      </div>
    </section>
  );
}

export function Group({ title, count, footnote, children }: GroupProps) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <LayoutSectionTitle>{title}</LayoutSectionTitle>
        {count ? <span className="text-sm tabular-nums text-muted-foreground">{count}</span> : null}
      </div>
      <ul className="flex flex-col divide-y divide-border border-y border-border">{children}</ul>
      {footnote ? <LayoutSectionItemFootnote>{footnote}</LayoutSectionItemFootnote> : null}
    </div>
  );
}

export function Row({ className, ...props }: ComponentProps<"li">) {
  return <li className={cn("flex min-h-12 flex-wrap items-start gap-x-3 gap-y-2 py-3", className)} {...props} />;
}

export function RowText({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-1 basis-64 flex-col gap-0.5">{children}</div>;
}

export function OrganizationSet({ children = "Set by your organization" }: OrganizationSetProps) {
  return <span role="status" className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground"><Lock aria-hidden className="size-3" />{children}</span>;
}

const AVAILABLE_POSITIONS: Record<Dial, number> = { blocked: 0, ask_every_time: 1, member_chat: 2, member_always: 3, pre_approved: 3 };

export function AskDial({ value, onChange, bound, boundBy, "aria-label": label }: AskDialProps) {
  const reasonId = useId();
  const available = MEMBER_DIALS.slice(0, AVAILABLE_POSITIONS[bound]);
  const selected = available.includes(value) ? value : available.at(-1);
  const owner = boundBy?.name ?? "Your organization";
  const reason = bound === "blocked" ? `${owner} blocks this.`
    : bound === "ask_every_time" ? `${owner} asks you every time.`
    : bound === "member_chat" ? `${owner} limits approvals to one chat.`
    : undefined;

  return (
    <div className="ml-auto flex max-w-full flex-col items-end gap-1.5">
      <ToggleGroup
        aria-label={label}
        aria-describedby={reason ? reasonId : undefined}
        variant="segmented"
        size="xs"
        spacing={1}
        className="max-w-full flex-wrap justify-end gap-1"
        value={selected ? [selected] : []}
        onValueChange={([next]) => {
          const choice = available.find((position) => position === next);
          if (choice) onChange?.(choice);
        }}
      >
        {MEMBER_DIALS.map((position) => {
          const locked = !available.includes(position);
          const item = (
            <ToggleGroupItem
              key={position}
              value={position}
              disabled={locked}
              aria-describedby={locked ? reasonId : undefined}
              className={cn(
                "px-2.5 aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-xs aria-pressed:ring-1 aria-pressed:ring-border/70",
                locked && "text-muted-foreground/65 disabled:opacity-100",
              )}
            >
              <span>{MEMBER_DIAL_LABEL[position]}</span>
              {locked ? <Lock aria-hidden className="size-3 shrink-0 text-muted-foreground/80" strokeWidth={1.5} /> : null}
            </ToggleGroupItem>
          );
          return locked ? (
            <Tooltip key={position}>
              <TooltipTrigger render={<span className="inline-flex cursor-not-allowed" />}>{item}</TooltipTrigger>
              <TooltipContent>{reason}</TooltipContent>
            </Tooltip>
          ) : item;
        })}
      </ToggleGroup>
      {reason ? (
        <p id={reasonId} className="flex items-center gap-1 text-xs text-muted-foreground">
          <Lock aria-hidden className="size-3 shrink-0" strokeWidth={1.5} />
          <span>{reason}</span>
        </p>
      ) : null}
    </div>
  );
}

const PREVIEW_DIALS = [
  { title: "Use private values on websites", bound: "member_chat", boundBy: { layer: "org", name: "Everyone at Acme" } },
  { title: "Use production keys", bound: "ask_every_time", boundBy: { layer: "team", name: "Finance" } },
  { title: "Use private values in programs", bound: "blocked", boundBy: { layer: "team", name: "Support" } },
] as const;

const PREVIEW_APPROVALS = [SECRETS.freestyle, SECRETS.github, SECRETS.gemini];
const PREVIEW_STATE: Record<MemberDial, string> = {
  every_time: "Asked every time.",
  per_chat: "Asked once per chat.",
  remember: "Asked once, then remembered.",
};

export function Preview() {
  const [value, setValue] = useState<MemberDial>("per_chat");
  const [websiteDial, setWebsiteDial] = useState<MemberDial>("remember");
  const [approvals, setApprovals] = useState(PREVIEW_APPROVALS);
  const title = "Ask before using a private value";

  return (
    <SettingsFrame className="h-[50rem]">
      <LayoutSection>
        <Group title="Private values">
          <Row className="items-center">
            <RowText>
              <LayoutSectionItemTitle>{title}</LayoutSectionItemTitle>
              <LayoutSectionItemDescription>{PREVIEW_STATE[value]} Set by you.</LayoutSectionItemDescription>
            </RowText>
            <AskDial aria-label={title} value={value} onChange={setValue} bound="member_always" />
          </Row>
          {PREVIEW_DIALS.map(({ title, bound, boundBy }) => (
            <Row key={bound} className="items-center">
              <RowText><LayoutSectionItemTitle>{title}</LayoutSectionItemTitle></RowText>
              <AskDial aria-label={title} value={bound === "member_chat" ? websiteDial : "remember"} bound={bound} boundBy={boundBy} onChange={bound === "member_chat" ? setWebsiteDial : undefined} />
            </Row>
          ))}
          <Row className="items-center">
            <RowText>
              <LayoutSectionItemTitle className="flex-wrap gap-x-3">Paste values into the card <OrganizationSet>Set by Engineering</OrganizationSet></LayoutSectionItemTitle>
            </RowText>
            <Switch aria-label="Paste values into the card" checked={false} disabled className="ml-auto shrink-0" />
          </Row>
        </Group>
        <Group title="Secrets the agent can use" count={`${approvals.length} ${approvals.length === 1 ? "choice" : "choices"}`} footnote="Approvals stay on this computer. No value is kept.">
          {approvals.map(({ id, name }) => (
            <Row key={id} className="items-center">
              <RowText><LayoutSectionItemTitle><span className="break-all font-mono">{name}</span></LayoutSectionItemTitle></RowText>
              <Button size="sm" variant="outline" className="ml-auto" aria-label={`Stop allowing ${name}`} onClick={() => setApprovals((current) => current.filter((entry) => entry.id !== id))}>Stop allowing</Button>
            </Row>
          ))}
          {!approvals.length ? (
            <Row className="items-center">
              <LayoutSectionItemDescription>No private values are always allowed.</LayoutSectionItemDescription>
              <Button size="sm" variant="outline" className="ml-auto" onClick={() => setApprovals(PREVIEW_APPROVALS)}>Reset preview</Button>
            </Row>
          ) : null}
        </Group>
      </LayoutSection>
    </SettingsFrame>
  );
}
