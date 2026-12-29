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

export type GeneralSettingsViewProps = {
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
  { tab: "preferences", icon: Cog, get title() { return t("settings.preferences"); }, get desc() { return t("settings.default_model_reasoning_and_compaction"); } },
  { tab: "permissions", icon: FolderLock, get title() { return t("settings.permissions"); }, get desc() { return t("settings.authorized_folders_and_file_access"); } },
  { tab: "advanced", icon: Wrench, get title() { return t("mcp.advanced"); }, get desc() { return t("settings.runtime_engine_recovery_and_developer_options"); } },
];

const globalCards: SettingsCardDefinition[] = [
  { tab: "ai", icon: Sparkles, get title() { return t("common.ai_providers"); }, get desc() { return t("settings.connect_services_that_provide_ai_models"); } },
  { tab: "cloud-account", icon: Cloud, titleKey: "den.account_title", descKey: "den.account_description" },
  { tab: "appearance", icon: Paintbrush, get title() { return t("settings.appearance_title"); }, get desc() { return t("settings.theme_font_size_and_display"); } },
  { tab: "shortcuts", icon: Keyboard, get title() { return t("settings.keyboard_shortcuts"); }, get desc() { return t("settings.keys_that_switch_to_your_saved_models"); } },
  { tab: "environment", icon: Terminal, get title() { return t("settings.provider_source_env"); }, get desc() { return t("settings.environment_variables_and_paths"); } },
  { tab: "updates", icon: RefreshCcw, get title() { return t("settings.tab_updates"); }, get desc() { return t("settings.app_version_and_update_channel"); } },
];

const projectAppCards = [...workspaceCards, ...globalCards].map((card): SettingsCardDefinition =>
  card.tab === "preferences" ? { tab: card.tab, icon: card.icon, titleKey: "settings.preferences", descKey: "project_settings.preferences_desc" } : card);

function cardTitle(card: SettingsCardDefinition) {
  return "titleKey" in card ? t(card.titleKey) : card.title;
}

function cardDescription(card: SettingsCardDefinition) {
  return "descKey" in card ? t(card.descKey) : card.desc;
}

function SettingsCard(props: {
  icon: typeof Sparkles;
  title: string;
  desc: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="flex items-center gap-3 rounded-2xl border border-dls-border bg-dls-surface p-4 text-left transition-colors hover:bg-dls-hover"
    >
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-dls-border bg-dls-hover">
        <props.icon size={16} className="text-dls-secondary" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-dls-text">{props.title}</div>
        <div className="text-[11px] text-dls-secondary">{props.desc}</div>
      </div>
      <ArrowRight size={14} className="shrink-0 text-dls-secondary" />
    </button>
  );
}

export function GeneralSettingsView(props: GeneralSettingsViewProps) {
  return (
    <div className="w-full max-w-3xl space-y-8">
      {props.projects ? props.onOpenChatSettings ? (
        <div className="grid grid-cols-2 gap-2">
          <SettingsCard
            icon={MessagesSquare}
            title="OpenWork Chat"
            desc={t("project_settings.chats_desc")}
            onClick={props.onOpenChatSettings}
          />
        </div>
      ) : null : <div className="space-y-3">
        <div className="text-[11px] font-semibold uppercase tracking-[0.15em] text-dls-secondary">
          {t("session.workspace_fallback")}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {workspaceCards.map((card) => (
            <SettingsCard
              key={card.tab}
              icon={card.icon}
              title={cardTitle(card)}
              desc={cardDescription(card)}
              onClick={() => props.onNavigateTab(card.tab)}
            />
          ))}
        </div>
      </div>}

      <div className="space-y-3">
        <div className="text-[11px] font-semibold uppercase tracking-[0.15em] text-dls-secondary">
          {props.projects ? t("project_settings.app") : t("plugins.scope_global")}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {(props.projects ? projectAppCards : globalCards).map((card) => (
            <SettingsCard
              key={card.tab}
              icon={card.icon}
              title={cardTitle(card)}
              desc={cardDescription(card)}
              onClick={() => props.onNavigateTab(card.tab)}
            />
          ))}
        </div>
      </div>

      <div className="space-y-3">
        <div className="text-[11px] font-semibold uppercase tracking-[0.15em] text-dls-secondary">
          {t("settings.help")}
        </div>
        <div className="rounded-2xl border border-dls-border bg-dls-surface p-4">
          <div className="space-y-3">
            <div>
              <div className="flex items-center gap-2">
                <LifeBuoy size={14} className="text-dls-secondary" />
                <div className="text-[13px] font-medium text-dls-text">{t("settings.feedback_title")}</div>
              </div>
              <div className="mt-1 max-w-[58ch] text-[11px] text-dls-secondary">{t("settings.feedback_desc")}</div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={props.onSendFeedback}
              >
                <MessageCircle size={12} />
                {t("settings.send_feedback")}
                <ArrowUpRight size={11} />
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={props.onReportIssue}
              >
                {t("settings.report_issue")}
                <ArrowUpRight size={11} />
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
