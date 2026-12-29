import type { PersonalAgentConnectionTools, PersonalAgentSkill } from "@openwork/types/den/personal-agents";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { currentLocale, t } from "@/i18n";
import { cn } from "@/lib/utils";

import type { AgentSettingsScope } from "./agent-chat-store";
import { AgentConnectionLogo } from "./agent-connection-logo";
import { toolAccessSummary } from "./agent-permission-words";
import type { AgentsRuntime } from "./agents-runtime";
import { useAgentToolsQuery } from "./use-agent-permissions";

function canUse(connection: PersonalAgentConnectionTools): boolean {
  return connection.available && (!connection.blocked || connection.onlyChosenTools) && !connection.lockedByOrganization
    && connection.tools.some((tool) => !tool.lockedByOrganization && tool.access !== "block");
}

type CanUseCatalog = {
  connections: readonly PersonalAgentConnectionTools[];
  skills?: readonly PersonalAgentSkill[];
};

type CanUseSection = Exclude<AgentSettingsScope, "all">;

function namesSummary(names: string[], empty: string): string {
  if (names.length === 0) return empty;
  const apps = new Intl.ListFormat(currentLocale(), { style: "short", type: "unit" }).format(names.slice(0, 2));
  return names.length > 2 ? t("agents.can_use_more", { apps, count: names.length - 2 }) : apps;
}

const SHORT_DESCRIPTION = 80;

function shortDescription(description: string): string | null {
  const text = description.trim();
  return text && text.length <= SHORT_DESCRIPTION ? text : null;
}

export function agentConnectorsSummary(catalog: CanUseCatalog | undefined, failed = false): string | null {
  if (!catalog) return failed ? t("agents.can_use_unverified") : null;
  return namesSummary(catalog.connections.flatMap((connection) => canUse(connection) ? [connection.name] : []), t("agents.can_use_empty"));
}

export function agentSkillsSummary(catalog: CanUseCatalog | undefined, failed = false): string | null {
  if (!catalog) return failed ? t("agents.can_use_skills_unverified") : null;
  return namesSummary((catalog.skills ?? []).flatMap((skill) => skill.granted ? [skill.title] : []), t("agents.can_use_skills_empty"));
}

export function AgentCanUse({ runtime, agentId, onOpen }: {
  runtime: AgentsRuntime;
  agentId: string;
  onOpen: (scope: CanUseSection) => void;
}) {
  const catalog = useAgentToolsQuery(runtime, agentId);
  const failed = catalog.isError && !catalog.data;
  const connections = catalog.data?.connections ?? [];
  const skills = catalog.data?.skills ?? [];
  const usable = connections.filter(canUse);
  const grantedSkills = skills.filter((skill) => skill.granted);
  const offComputer = !catalog.isError && connections.find((connection) => connection.connectionId === "computer" && !canUse(connection));
  const off = connections.length - usable.length - (offComputer ? 1 : 0);
  const retry = () => { void catalog.refetch(); };
  return (
    <>
      <CanUseList
        section="connectors"
        summary={agentConnectorsSummary(catalog.data, catalog.isError)}
        loading={catalog.isPending}
        failed={failed}
        empty={usable.length === 0}
        onManage={() => onOpen("connectors")}
        onRetry={retry}
        footer={<>
          {offComputer && (
            <PublicPart path="agents.panel.access.computer" value={{ Icon: ChevronRight, invoke: () => onOpen("connectors") }}>
              {({ Icon, invoke }) => (
                <Button type="button" variant="ghost" data-agent-computer-access className="h-auto min-h-11 w-full justify-start gap-2.5 rounded-lg px-1.5 py-1.5 text-start hover:bg-muted/50" onClick={invoke}>
                  <AgentConnectionLogo connectionId={offComputer.connectionId} name={offComputer.name} muted />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium text-foreground">{offComputer.name}</span>
                    <span className="block text-xs font-normal text-muted-foreground">{toolAccessSummary(offComputer)}</span>
                  </span>
                  <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                </Button>
              )}
            </PublicPart>
          )}
          {usable.length > 0 && off > 0 && <p className="px-1.5 pt-1 text-xs text-muted-foreground">{t("agents.can_use_off", { count: off })}</p>}
        </>}
      >
        {usable.map((connection) => (
          <li key={connection.connectionId} data-agent-can-use-row={connection.name} className="flex min-h-11 items-center gap-2.5 px-1.5 py-1.5">
            <AgentConnectionLogo connectionId={connection.connectionId} name={connection.name} />
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium text-foreground">{connection.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{connection.connectionId !== "computer" && connection.onlyChosenTools && connection.blocked
                ? t("agents.can_use_only", { count: connection.tools.filter((tool) => tool.chosen !== null && tool.chosen !== "block").length })
                : toolAccessSummary(connection)}</span>
            </span>
          </li>
        ))}
      </CanUseList>
      {(catalog.isPending || failed || skills.length > 0) && (
        <CanUseList
          section="skills"
          summary={agentSkillsSummary(catalog.data, catalog.isError)}
          loading={catalog.isPending}
          failed={failed}
          empty={grantedSkills.length === 0}
          onManage={() => onOpen("skills")}
          onRetry={retry}
          className="border-t border-border/60 pt-3"
        >
          {grantedSkills.map((skill) => {
            const description = shortDescription(skill.description);
            return (
              <li key={skill.id} data-agent-can-use-skill={skill.name} className="flex min-h-11 items-center gap-2.5 px-1.5 py-1.5">
                <AgentConnectionLogo connectionId="skills" name={skill.title} />
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-medium text-foreground">{skill.title}</span>
                  {description && <span data-agent-can-use-skill-description className="block truncate text-xs text-muted-foreground">{description}</span>}
                </span>
              </li>
            );
          })}
        </CanUseList>
      )}
    </>
  );
}

function CanUseList({ section, summary, loading, failed, empty, onManage, onRetry, footer, className, children }: {
  section: CanUseSection;
  summary: string | null;
  loading: boolean;
  failed: boolean;
  empty: boolean;
  onManage: () => void;
  onRetry: () => void;
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const title = t(section === "connectors" ? "agents.permissions_connectors" : "agents.permissions_skills");
  const manage = t(section === "connectors" ? "agents.can_use_manage_connectors" : "agents.can_use_manage_skills");
  return (
    <section data-agent-can-use-section={section} className={cn("flex flex-col", className)}>
      <PublicPart path="agents.panel.access.manage" value={{ label: t("agents.can_use_manage"), title, Icon: ChevronRight, scope: section, invoke: onManage }}>
        {({ title, label, Icon, invoke }) => (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-agent-can-use={section}
            aria-label={summary ? `${manage}: ${summary}` : manage}
            className="h-8 w-full min-w-0 justify-between gap-1 rounded-lg px-1.5 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            onClick={invoke}
          >
            <span className="text-xs font-medium">{title}</span>
            <span className="flex items-center gap-0.5 text-xs font-normal">{label}<Icon aria-hidden="true" className="size-3.5" /></span>
          </Button>
        )}
      </PublicPart>
      {loading ? (
        <div className="px-1.5 py-1.5" aria-hidden="true">
          <Skeleton className="h-7 w-full rounded-lg" />
        </div>
      ) : failed ? (
        <div className="flex min-h-9 items-center justify-between gap-2 px-1.5">
          <p role="status" data-agent-can-use-failed={section} className="text-xs text-muted-foreground">{summary}</p>
          <PublicPart path="agents.panel.access.retry" value={{ label: t("common.retry"), scope: section, invoke: onRetry }}>
            {({ label, invoke }) => (
              <Button type="button" variant="ghost" size="xs" data-agent-can-use-retry onClick={invoke}>{label}</Button>
            )}
          </PublicPart>
        </div>
      ) : empty ? (
        <p data-agent-can-use-empty={section} className="px-1.5 py-1.5 text-xs leading-5 text-muted-foreground">{summary}</p>
      ) : (
        <ul className="divide-y divide-border/40">{children}</ul>
      )}
      {footer}
    </section>
  );
}
