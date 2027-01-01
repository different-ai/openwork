/** @jsxImportSource react */
import {
  ArrowRight,
  ArrowUpRight,
  Cloud,
  Cog,
  FolderLock,
  Keyboard,
  LifeBuoy,
  MessagesSquare,
  MessageCircle,
  Paintbrush,
  RefreshCcw,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";

import { t } from "../../../../i18n";
import type { SettingsTab } from "../../../../app/types";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

export type GeneralSettingsViewProps = {
  connectionImport?: React.ReactNode;
  onNavigateTab: (tab: SettingsTab) => void;
  projects?: boolean;
  onOpenChatSettings?: () => void;
  developerMode: boolean;
  onSendFeedback: () => void;
  onReportIssue: () => void;
};

type SettingsCardDefinition = { tab: SettingsTab; icon: typeof Sparkles }
  & ({ title: string } | { titleKey: string })
  & ({ desc: string } | { descKey: string });

const workspaceCards: SettingsCardDefinition[] = [
  { tab: "preferences", icon: Cog, title: "Preferences", desc: "Default model, reasoning, and compaction." },
  { tab: "permissions", icon: FolderLock, title: "Permissions", desc: "Authorized folders and file access." },
  { tab: "advanced", icon: Wrench, title: "Advanced", desc: "Runtime, engine, recovery, and developer options." },
];

const globalCards: SettingsCardDefinition[] = [
  { tab: "ai", icon: Sparkles, title: "AI Providers", desc: "Connect services that provide AI models." },
  { tab: "cloud-account", icon: Cloud, titleKey: "den.account_title", descKey: "den.account_description" },
  { tab: "appearance", icon: Paintbrush, title: "Appearance", desc: "Theme, font size, and display." },
  { tab: "shortcuts", icon: Keyboard, title: "Keyboard shortcuts", desc: "Keys that switch to your saved models." },
  { tab: "environment", icon: Terminal, title: "Environment", desc: "Environment variables and paths." },
  { tab: "updates", icon: RefreshCcw, title: "Updates", desc: "App version and update channel." },
];

const projectAppCards = [...workspaceCards, ...globalCards].map((card): SettingsCardDefinition =>
  card.tab === "preferences" ? { tab: card.tab, icon: card.icon, title: "Preferences", descKey: "project_settings.preferences_desc" } : card);

function cardTitle(card: SettingsCardDefinition) {
  return "titleKey" in card ? t(card.titleKey) : card.title;
}

function cardDescription(card: SettingsCardDefinition) {
  return "descKey" in card ? t(card.descKey) : card.desc;
}

function SettingsCard(props: {
  scope: "workspace" | "global";
  card: SettingsCardDefinition;
  onClick: () => void;
}) {
  const { card, scope } = props;
  const identity = { scope, tab: card.tab };
  return (
    <PublicPart path="settings.general.card" value={{ ...identity, Icon: card.icon, label: cardTitle(card), invoke: props.onClick }}>
      {({ Icon, label, invoke }) => (
        <button
          type="button"
          onClick={invoke}
          className="flex items-center gap-3 rounded-2xl border border-dls-border bg-dls-surface p-4 text-left transition-colors hover:bg-dls-hover"
        >
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-dls-border bg-dls-hover">
            <Icon size={16} className="text-dls-secondary" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-dls-text">{label}</div>
            <PublicPart path="settings.general.card.description" value={{ ...identity, label: cardDescription(card) }}>
              {({ label }) => <div className="text-[11px] text-dls-secondary">{label}</div>}
            </PublicPart>
          </div>
          <ArrowRight size={14} className="shrink-0 text-dls-secondary" />
        </button>
      )}
    </PublicPart>
  );
}

export function GeneralSettingsView(props: GeneralSettingsViewProps) {
  const cards = (scope: "workspace" | "global", label: string, items: SettingsCardDefinition[]) => (
    <div className="space-y-3">
      <div className="text-[11px] font-semibold uppercase tracking-[0.15em] text-dls-secondary">
        {label}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {items.map((card) => (
          <SettingsCard key={card.tab} scope={scope} card={card} onClick={() => props.onNavigateTab(card.tab)} />
        ))}
      </div>
    </div>
  );
  const onOpenChatSettings = props.projects ? props.onOpenChatSettings : undefined;
  const slots = {
    workspace: props.projects && !onOpenChatSettings ? null : (
      <PublicPart path="settings.general.workspace" value={{ label: onOpenChatSettings ? "OpenWork Chat" : "Workspace" }}>
        {({ label }) => onOpenChatSettings ? (
          <div className="grid grid-cols-2 gap-2">
            <SettingsCard
              scope="workspace"
              card={{ tab: "project", title: label, icon: MessagesSquare, descKey: "project_settings.chats_desc" }}
              onClick={onOpenChatSettings}
            />
          </div>
        ) : cards("workspace", label, workspaceCards)}
      </PublicPart>
    ),
    global: (
      <>
        <PublicPart path="settings.general.global" value={{ label: props.projects ? t("project_settings.app") : "Global" }}>
          {({ label }) => cards("global", label, props.projects ? projectAppCards : globalCards)}
        </PublicPart>
        {props.connectionImport}
      </>
    ),
    help: (
      <PublicPart path="settings.general.help" value={{ label: "Help" }}>
        {({ label }) => (
          <div className="space-y-3">
            <div className="text-[11px] font-semibold uppercase tracking-[0.15em] text-dls-secondary">
              {label}
            </div>
            <div className="rounded-2xl border border-dls-border bg-dls-surface p-4">
              <div className="space-y-3">
                <div>
                  <PublicPart path="settings.general.help.heading" value={{ label: t("settings.feedback_title"), Icon: LifeBuoy }}>
                    {({ label, Icon }) => (
                      <div className="flex items-center gap-2">
                        <Icon size={14} className="text-dls-secondary" />
                        <div className="text-[13px] font-medium text-dls-text">{label}</div>
                      </div>
                    )}
                  </PublicPart>
                  <div className="mt-1 max-w-[58ch] text-[11px] text-dls-secondary">{t("settings.feedback_desc")}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <PublicPart path="settings.general.help.feedback" value={{ label: t("settings.send_feedback"), Icon: MessageCircle }}>
                    {({ label, Icon }) => (
                      <Button variant="outline" size="sm" onClick={props.onSendFeedback}>
                        <Icon size={12} />
                        {label}
                        <ArrowUpRight size={11} />
                      </Button>
                    )}
                  </PublicPart>
                  <PublicPart path="settings.general.help.reportIssue" value={{ label: t("settings.report_issue") }}>
                    {({ label }) => (
                      <Button variant="outline" size="sm" onClick={props.onReportIssue}>
                        {label}
                        <ArrowUpRight size={11} />
                      </Button>
                    )}
                  </PublicPart>
                </div>
              </div>
            </div>
          </div>
        )}
      </PublicPart>
    ),
  };
  return (
    <PublicPart path="settings.general" value={{ slots }}>
      {({ slots }) => (
        <div className="w-full max-w-3xl space-y-8">
          {slots.workspace}
          {slots.global}
          {slots.help}
        </div>
      )}
    </PublicPart>
  );
}
