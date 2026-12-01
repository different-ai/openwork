import type { PersonalAgentConnectionTools, PersonalAgentSkill } from "@openwork/types/den/personal-agents";
import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { currentLocale, t } from "@/i18n";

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

export function agentCanUseSummary(catalog: CanUseCatalog | undefined, failed = false): string | null {
  if (!catalog) return failed ? t("agents.can_use_unverified") : null;
  const names = [
    ...catalog.connections.flatMap((connection) => canUse(connection) ? [connection.name] : []),
    ...(catalog.skills ?? []).flatMap((skill) => skill.granted ? [skill.title] : []),
  ];
  if (names.length === 0) return t("agents.can_use_empty");
  const apps = new Intl.ListFormat(currentLocale(), { style: "short", type: "unit" }).format(names.slice(0, 2));
  return names.length > 2 ? t("agents.can_use_more", { apps, count: names.length - 2 }) : apps;
}

export function AgentCanUse({ runtime, agentId, onOpen }: {
  runtime: AgentsRuntime;
  agentId: string;
  onOpen: () => void;
}) {
  const catalog = useAgentToolsQuery(runtime, agentId);
  const summary = agentCanUseSummary(catalog.data, catalog.isError);
  const connections = catalog.data?.connections ?? [];
  const skills = catalog.data?.skills ?? [];
  const usable = connections.filter(canUse);
  const grantedSkills = skills.filter((skill) => skill.granted);
  const hasItems = usable.length > 0 || grantedSkills.length > 0;
  const offComputer = !catalog.isError && connections.find((connection) => connection.connectionId === "computer" && !canUse(connection));
  const off = connections.length - usable.length - (offComputer ? 1 : 0);
  const title = t("agents.permissions_tools");
  return (
    <section data-agent-can-use-list className="flex flex-col">
      <Button
        type="button"
        variant="ghost"
        size="xs"
        data-agent-can-use="panel"
        aria-label={hasItems && summary ? `${t("agents.can_use_label")} ${summary}` : title}
        className="h-8 w-full min-w-0 justify-between gap-1 rounded-lg px-1.5 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
        onClick={onOpen}
      >
        <span className="text-xs font-medium">{title}</span>
        <span className="flex items-center gap-0.5 text-xs font-normal">{t("agents.can_use_manage")}<ChevronRight aria-hidden="true" className="size-3.5" /></span>
        {!hasItems && summary !== null && <span className="sr-only">{summary}</span>}
      </Button>
      {summary === null ? (
        <div className="space-y-1.5 px-1.5 py-1.5" aria-hidden="true">
          <Skeleton className="h-7 w-full rounded-lg" />
        </div>
      ) : !hasItems ? (
        <p className="px-1.5 py-1.5 text-xs leading-5 text-muted-foreground">{summary}</p>
      ) : (
        <ul className="divide-y divide-border/40">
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
          {grantedSkills.map((skill) => (
            <li key={skill.id} data-agent-can-use-skill={skill.name} className="flex min-h-11 items-center gap-2.5 px-1.5 py-1.5">
              <AgentConnectionLogo connectionId="skills" name={skill.title} />
              <span className="min-w-0">
                <span className="block truncate text-[13px] font-medium text-foreground">{skill.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{t("agents.permissions_skill_tag")}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {offComputer && (
        <Button type="button" variant="ghost" data-agent-computer-access className="h-auto min-h-11 w-full justify-start gap-2.5 rounded-lg px-1.5 py-1.5 text-start hover:bg-muted/50" onClick={onOpen}>
          <AgentConnectionLogo connectionId={offComputer.connectionId} name={offComputer.name} muted />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-foreground">{offComputer.name}</span>
            <span className="block text-xs font-normal text-muted-foreground">{toolAccessSummary(offComputer)}</span>
          </span>
          <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground" />
        </Button>
      )}
      {hasItems && off > 0 && <p className="px-1.5 pt-1 text-xs text-muted-foreground">{t("agents.can_use_off", { count: off })}</p>}
    </section>
  );
}
