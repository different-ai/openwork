import type { PersonalAgentAccess, PersonalAgentConnectionTools, PersonalAgentDetail, PersonalAgentSkill, PersonalAgentSpend, PersonalAgentTool } from "@openwork/types/den/personal-agents";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, ChevronRight, Lock, Search, X } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";

import { useHostSubmit } from "@/react-app/kernel/modules/host-submit";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { currentLocale, t } from "@/i18n";
import { cn } from "@/lib/utils";

import { searchAgentCatalog } from "./agent-catalog-search";
import type { AgentSettingsScope } from "./agent-chat-store";
import { AgentConnectionLogo } from "./agent-connection-logo";
import { AgentSlackPosting } from "./agent-slack-posting";
import { agentOwnerFirstName, agentSpendLine, formatAgentMoney, parseBudgetDollars, toolAccessSummary, toolControlState } from "./agent-permission-words";
import { firstName } from "./agent-words";
import type { AgentsRuntime } from "./agents-runtime";
import { useAgentToolsQuery, useSaveAgentSettings, useShareAgentLogin, useToggleAgentSkill } from "./use-agent-permissions";
import { agentsQueryRoot, pendingRoutineMessage } from "./use-agents";

const BUDGET_OPTIONS = [5_000_000, 10_000_000, 25_000_000, 50_000_000];

type ToolRowProps = {
  tool: PersonalAgentTool;
  lockReason: string | null;
  sentMessage?: string;
  onChange: (access: PersonalAgentAccess) => void;
};

function ToolRow({ tool, lockReason, sentMessage, onChange }: ToolRowProps) {
  const titleId = useId();
  const reasonId = useId();
  const control = toolControlState(tool);
  const reason = [lockReason, control.hint].filter(Boolean).join(" ");
  return (
    <li data-agent-tool={tool.name} className="border-t border-border/50 py-1.5 first:border-t-0">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <span id={titleId} className="min-w-0 wrap-anywhere text-xs text-foreground">{tool.title}</span>
        <PublicPart path="agents.settings.connectors.row.tools" value={{ write: tool.write, disabled: Boolean(lockReason), allowDisabled: control.allowDisabled }}>
          <ToggleGroup
            aria-labelledby={titleId}
            aria-describedby={reason ? reasonId : undefined}
            variant="segmented"
            size="xs"
            spacing={1}
            className="shrink-0"
            disabled={Boolean(lockReason)}
            value={[control.access]}
            onValueChange={([value]) => {
              if (lockReason) return;
              if (value === "allow" && control.allowDisabled) return;
              if (value === "allow" || value === "ask" || value === "block") onChange(value);
              else if (tool.chosen === null && !control.hint) onChange(control.access);
            }}
          >
            <ToggleGroupItem value="allow" disabled={control.allowDisabled} data-agent-tool-access="allow" className="px-1.5">{t("agents.permissions_allow")}</ToggleGroupItem>
            <ToggleGroupItem value="ask" data-agent-tool-access="ask" className="px-1.5">{t("agents.permissions_ask")}</ToggleGroupItem>
            <ToggleGroupItem value="block" data-agent-tool-access="block" className="px-1.5">{t("agents.permissions_block")}</ToggleGroupItem>
          </ToggleGroup>
        </PublicPart>
      </div>
      {reason && <p id={reasonId} className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">{lockReason && <Lock aria-hidden="true" className="size-3 shrink-0" />}{reason}</p>}
      {sentMessage && <p role="status" className="mt-1 text-xs text-muted-foreground">{sentMessage}</p>}
    </li>
  );
}

function ConnectionRow({ posting, connection, matchedTools, autoExpand, searchKey, collaboratorReason, sentTool, sentConnection, saving, memberId, onShare, onConnectionChange, onChange }: {
  posting?: React.ReactNode;
  connection: PersonalAgentConnectionTools;
  matchedTools: PersonalAgentTool[] | null;
  autoExpand: boolean;
  searchKey: string;
  collaboratorReason: string | null;
  sentTool: { name: string; message: string } | null;
  sentConnection: string | null;
  memberId: string | null;
  onShare: (shared: boolean) => void;
  onConnectionChange: (enabled: boolean) => void;
  saving: boolean;
  onChange: (toolName: string, access: PersonalAgentAccess) => void;
}) {
  const titleId = useId();
  const statusId = useId();
  const reasonId = useId();
  const sharedLabelId = useId();
  const [manualOpenState, setManualOpenState] = useState<{ key: string; open: boolean } | null>(null);
  const [showAllToolsKey, setShowAllToolsKey] = useState<string | null>(null);

  const manualOpen = manualOpenState?.key === searchKey ? manualOpenState.open : null;
  const showAllTools = showAllToolsKey === searchKey;

  const enabled = !connection.blocked && !connection.lockedByOrganization;
  const canExpand = !connection.lockedByOrganization && connection.connectionId !== "computer" && connection.tools.length > 0;
  const open = canExpand && (manualOpen ?? autoExpand);
  const visibleTools = matchedTools !== null && !showAllTools ? matchedTools : connection.tools;
  const hiddenToolCount = matchedTools !== null && !showAllTools ? Math.max(0, connection.tools.length - matchedTools.length) : 0;
  const status = toolAccessSummary(connection);
  const plainOff = status === t("agents.permissions_connection_off");
  const chevron = canExpand
    ? <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 ease-out group-aria-expanded:rotate-90" />
    : <span aria-hidden="true" className="size-3.5 shrink-0" />;
  const logo = <AgentConnectionLogo connectionId={connection.connectionId} name={connection.name} muted={!enabled && !connection.onlyChosenTools} />;
  const summary = (
    <span className="min-w-0 flex-1">
      <span id={titleId} title={connection.name} className="block truncate text-[13px] font-medium text-foreground">{connection.name}</span>
      {connection.sharedLogin && <span className="block truncate text-xs text-muted-foreground">{t("agents.permissions_shared_account", { name: firstName(connection.sharedLogin.name) })}</span>}
      <span id={statusId} data-agent-connection-status title={plainOff ? undefined : status} className={plainOff ? "sr-only" : "block truncate text-xs text-muted-foreground"}>{status}</span>
      {matchedTools !== null && !open && (
        <span className="block truncate text-xs text-muted-foreground">
          {t("agents.permissions_matching_tools", { count: matchedTools.length })}
        </span>
      )}
    </span>
  );

  return (
    <Collapsible open={open} onOpenChange={(next) => setManualOpenState({ key: searchKey, open: next })} data-agent-connection={connection.name} className="py-0.5">
      <PublicPart path="agents.settings.connectors.row" value={{ expanded: open, enabled, disabled: Boolean(collaboratorReason) || connection.lockedByOrganization }}>
        <div data-agent-connection-header className="flex min-h-11 items-center gap-2 rounded-lg px-2 py-1.5 transition-colors duration-150 hover:bg-muted/50">
          {canExpand ? (
            <CollapsibleTrigger
              render={<Button variant="ghost" />}
              data-agent-connection-toggle
              className="group h-auto min-w-0 flex-1 justify-start gap-2 rounded-md border-0 p-0 text-start font-normal hover:bg-transparent"
            >
              {chevron}
              {logo}
              {summary}
            </CollapsibleTrigger>
          ) : <div className="flex min-w-0 flex-1 items-center gap-2">{chevron}{logo}{summary}</div>}
          <Switch
            size="sm"
            data-agent-connection-switch={connection.name}
            aria-labelledby={titleId}
            aria-describedby={collaboratorReason ? `${statusId} ${reasonId}` : statusId}
            checked={enabled}
            disabled={Boolean(collaboratorReason) || connection.lockedByOrganization}
            onCheckedChange={onConnectionChange}
          />
        </div>
      </PublicPart>
      {collaboratorReason && <p id={reasonId} className="pb-1 pe-2 ps-9 text-xs text-muted-foreground">{collaboratorReason}</p>}
      {sentConnection && <p role="status" className="pb-1 pe-2 ps-9 text-xs text-muted-foreground">{sentConnection}</p>}
      {connection.canShareLogin && (
        <div className="flex min-h-9 items-center justify-between gap-3 pb-1 pe-2 ps-9">
          <span id={sharedLabelId} className="min-w-0 text-xs text-foreground">{t("agents.permissions_share_login")}</span>
          <PublicPart path="agents.settings.connectors.row.shareLogin" value={{ disabled: saving || Boolean(connection.sharedLogin && !memberId) }}>
            {({ disabled }) => (
              <Switch size="sm" aria-labelledby={sharedLabelId} data-agent-shared-login={connection.name}
                disabled={disabled}
                checked={connection.sharedLogin != null && connection.sharedLogin.memberId === memberId}
                onCheckedChange={onShare} />
            )}
          </PublicPart>
        </div>
      )}
      {canExpand && <CollapsibleContent>
        <div className="mb-1.5 me-2 ms-5 border-l border-border/60 ps-3 pt-1">
          {!enabled && <p data-agent-connection-off-hint className="pb-1.5 text-xs text-muted-foreground">{t("agents.permissions_off_pick_tools")}</p>}
          {[false, true].map((write) => {
            const tools = visibleTools.filter((tool) => tool.write === write);
            if (!tools.length) return null;
            return (
              <div key={String(write)} className="pb-1">
                <h4 className="pb-1 pt-1 text-[11px] font-medium text-muted-foreground">{write ? t("agents.permissions_changes") : t("agents.permissions_reads")}</h4>
                <ul>
                  {tools.map((tool) => (
                    <ToolRow
                      key={tool.name}
                      tool={tool}
                      lockReason={tool.lockedByOrganization ? t("agents.permissions_admin_blocked") : collaboratorReason}
                      sentMessage={sentTool?.name === tool.name ? sentTool.message : undefined}
                      onChange={(access) => onChange(tool.name, access)}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
          {visibleTools.some((tool) => tool.name === "slack_send_as_bot" && tool.access !== "block") && posting}
          {hiddenToolCount > 0 && (
            <PublicPart path="agents.settings.connectors.row.showAll" value={{ label: t("agents.permissions_show_all_tools", { count: connection.tools.length }), invoke: () => setShowAllToolsKey(searchKey) }}>
              {({ label, invoke }) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-agent-connection-show-all-tools
                  className="mt-0.5 h-6 px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
                  onClick={invoke}
                >
                  {label}
                </Button>
              )}
            </PublicPart>
          )}
        </div>
      </CollapsibleContent>}
    </Collapsible>
  );
}

function SkillRow({ skill, matchedInDescription, collaboratorReason, onChange }: {
  skill: PersonalAgentSkill;
  matchedInDescription?: boolean;
  collaboratorReason: string | null;
  onChange: (granted: boolean) => void;
}) {
  const titleId = useId();
  const reasonId = useId();
  return (
    <li data-agent-skill={skill.name} className="py-0.5">
      <PublicPart path="agents.settings.skills.row" value={{ disabled: Boolean(collaboratorReason), granted: skill.granted }}>
        <div className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors duration-150 hover:bg-muted/50">
          <div className="flex min-w-0 flex-1 items-center gap-2.5" title={skill.description || skill.title}>
            <AgentConnectionLogo connectionId="skills" name={skill.title} muted={!skill.granted} />
            <span className="min-w-0 flex-1">
              <span id={titleId} className="block truncate text-[13px] font-medium text-foreground">{skill.title}</span>
              {matchedInDescription && skill.description && (
                <span className="block truncate text-xs text-muted-foreground">{skill.description}</span>
              )}
            </span>
          </div>
          <Switch
            size="sm"
            data-agent-skill-switch={skill.name}
            aria-labelledby={titleId}
            aria-describedby={collaboratorReason ? reasonId : undefined}
            checked={skill.granted}
            disabled={Boolean(collaboratorReason)}
            onCheckedChange={onChange}
          />
        </div>
      </PublicPart>
      {collaboratorReason && <p id={reasonId} className="pb-1 pe-2 ps-11 text-xs text-muted-foreground">{collaboratorReason}</p>}
    </li>
  );
}

function CatalogLoadingSkeleton() {
  return (
    <PublicPart path="agents.settings.loading" value={{ label: t("agents.permissions_loading") }}>
      {({ label }) => (
        <div role="status" aria-label={label} className="space-y-1 px-2 py-1">
          {[0, 1, 2, 3, 4].map((index) => (
            <div key={index} className="flex h-11 items-center gap-2.5 px-1">
              <Skeleton className="size-7 shrink-0 rounded-lg" />
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className={cn("h-3 rounded", index % 2 === 0 ? "w-28" : "w-36")} />
                <Skeleton className={cn("h-2.5 rounded", index % 3 === 0 ? "w-20" : "w-24")} />
              </div>
              <Skeleton className="h-4 w-7 shrink-0 rounded-full" />
            </div>
          ))}
        </div>
      )}
    </PublicPart>
  );
}

function Spend({ spend }: { spend: PersonalAgentSpend }) {
  const { budgetMicros, monthMicros, unpricedTokens, overBudget } = spend;
  const line = agentSpendLine(spend);
  return (
    <PublicPart path="agents.settings.spend" value={{ overBudget, unpriced: unpricedTokens > 0 }}>
      <section className="space-y-1.5 border-t border-border/60 px-2 pt-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <h3 className="text-[13px] font-medium text-foreground">{t("agents.permissions_spend")}</h3>
          <p className="text-xs tabular-nums text-muted-foreground">{line}</p>
        </div>
        {budgetMicros === null
          ? <div aria-hidden="true" className="h-1 rounded-full bg-muted" />
          : <Progress aria-label={t("agents.permissions_spend")} aria-valuetext={line} value={budgetMicros === 0 ? 100 : Math.min(100, monthMicros / budgetMicros * 100)} className="gap-0 [&_[data-slot=progress-track]]:h-1" />}
        {unpricedTokens > 0 ? <p className="text-xs text-muted-foreground">{t("agents.permissions_unpriced", { tokens: new Intl.NumberFormat(currentLocale()).format(unpricedTokens) })}</p> : null}
        {overBudget ? <p className="text-xs text-muted-foreground">{t("agents.permissions_over_budget")}</p> : null}
      </section>
    </PublicPart>
  );
}

function budgetLabel(amount: number | null): string {
  return amount === null ? t("agents.permissions_no_budget") : formatAgentMoney(amount, amount % 1_000_000 === 0 ? 0 : 2);
}

function MonthlyBudget({ owner, budget, adminBudget, saving, onChange }: {
  owner: boolean;
  budget: number | null;
  adminBudget: number | null;
  saving: boolean;
  onChange: (amount: number | null) => void;
}) {
  const labelId = useId();
  const [open, setOpen] = useState(false);
  const submit = useHostSubmit();
  const [custom, setCustom] = useState("");
  const capsBudget = adminBudget !== null && (budget === null || adminBudget < budget);
  const customMicros = parseBudgetDollars(custom);
  const choose = (amount: number | null) => {
    setOpen(false);
    setCustom("");
    if (amount !== budget) onChange(amount);
  };
  return (
    <PublicPart path="agents.settings.budget" value={{ editable: owner, capped: capsBudget, saving }}>
      <section className="border-t border-border/60 px-2 pt-2">
        <div className="flex min-h-10 items-center justify-between gap-2">
          <h3 id={labelId} className="text-[13px] font-medium text-foreground">{t("agents.permissions_budget")}</h3>
          {owner ? (
            <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setCustom(""); }}>
              <PopoverTrigger render={<Button variant="outline" size="sm" disabled={saving} aria-labelledby={labelId}
                data-agent-budget className="gap-1 text-xs tabular-nums font-normal" />}>
                {budgetLabel(budget)}
                <ChevronDown aria-hidden="true" className="size-3.5 text-muted-foreground" />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-64 gap-2 p-2" aria-labelledby={labelId}>
                <div className="grid grid-cols-4 gap-1" data-agent-budget-presets>
                  {BUDGET_OPTIONS.map((amount) => (
                    <Button key={amount} type="button" size="sm" variant={amount === budget ? "secondary" : "ghost"}
                      aria-pressed={amount === budget} className="h-8 px-0 text-xs tabular-nums" onClick={() => choose(amount)}>
                      {budgetLabel(amount)}
                    </Button>
                  ))}
                </div>
                <PublicPart path="agents.settings.budget.form" value={{ saving: Boolean(saving) }}>
                  <form className="flex items-center gap-1.5" onSubmit={(event) => {
                    event.preventDefault();
                    if (!submit.accepts(event)) return;
                    if (customMicros !== null) choose(customMicros);
                  }}>
                    <InputGroup className="h-8 flex-1">
                      <InputGroupAddon align="inline-start"><InputGroupText>$</InputGroupText></InputGroupAddon>
                      <PublicPart path="agents.settings.budget.custom" value={{ placeholder: t("agents.permissions_budget_custom") }}>
                        {({ placeholder }) => (
                          <InputGroupInput onKeyDown={submit.enter} inputMode="decimal" autoComplete="off" value={custom} onChange={(event) => setCustom(event.target.value)}
                            placeholder={placeholder} aria-label={t("agents.permissions_budget_custom")}
                            aria-invalid={custom.trim() !== "" && customMicros === null} data-agent-budget-custom className="text-xs tabular-nums" />
                        )}
                      </PublicPart>
                    </InputGroup>
                    <PublicPart path="agents.settings.budget.save" value={{ disabled: customMicros === null }}>
                      {({ disabled }) => (
                        <Button ref={submit.button} type="submit" size="sm" className="h-8 text-xs" disabled={disabled}>{t("agents.permissions_budget_set")}</Button>
                      )}
                    </PublicPart>
                  </form>
                </PublicPart>
                <Button type="button" size="sm" variant={budget === null ? "secondary" : "ghost"} aria-pressed={budget === null}
                  data-agent-budget-none className="h-8 justify-start px-2 text-xs" onClick={() => choose(null)}>
                  {budgetLabel(null)}
                </Button>
              </PopoverContent>
            </Popover>
          ) : <p className="text-xs tabular-nums text-muted-foreground">{budgetLabel(budget)}</p>}
        </div>
        {capsBudget ? <p className="pt-1 text-xs text-muted-foreground">{t("agents.permissions_admin_budget", { amount: formatAgentMoney(adminBudget) })}</p> : null}
      </section>
    </PublicPart>
  );
}

export function AgentSettings({ runtime, agent, scope: initialScope = "all", onBack, onClose, titlebar }: {
  runtime: AgentsRuntime;
  agent: PersonalAgentDetail;
  scope?: AgentSettingsScope;
  onBack: () => void;
  onClose?: () => void;
  titlebar?: boolean;
}) {
  const catalog = useAgentToolsQuery(runtime, agent.agent.id);
  const save = useSaveAgentSettings(runtime, agent);
  const share = useShareAgentLogin(runtime, agent.agent.id);
  const toggleSkill = useToggleAgentSkill(runtime, agent.agent.id);
  const [confirm, setConfirm] = useState<PersonalAgentConnectionTools | null>(null);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<AgentSettingsScope>(initialScope);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const directory = useQuery({
    queryKey: [...agentsQueryRoot(runtime), "directory"],
    queryFn: () => runtime.client.getLibraryOrgDirectory(runtime.organizationId),
    enabled: agent.role === "manager" && Boolean(catalog.data?.connections.some((connection) => connection.canShareLogin && connection.sharedLogin)),
    staleTime: 60_000,
  });
  const memberId = agent.role === "owner" ? agent.agent.ownerMemberId : directory.data?.currentMemberId ?? null;
  const collaboratorReason = agent.role === "collaborator"
    ? t("agents.permissions_collaborator", { owner: agentOwnerFirstName(agent.owner) })
    : null;
  const budget = save.isPending && "monthlyBudgetMicros" in save.variables ? save.variables.monthlyBudgetMicros : agent.revision.monthlyBudgetMicros;
  const submitted = save.data && "request" in save.data ? save.variables : undefined;
  const sentTool = submitted && "tool" in submitted ? submitted.tool : null;
  const sentConnection = submitted && "connection" in submitted ? submitted.connection : null;
  const ownerName = firstName(agent.owner?.name);

  const totalConnections = catalog.data?.connections.length ?? 0;
  const totalSkills = catalog.data?.skills?.length ?? 0;
  const hasSkills = totalSkills > 0;
  const hasCatalogItems = totalConnections > 0 || totalSkills > 0;
  const effectiveScope: AgentSettingsScope = hasSkills ? scope : "connectors";

  const search = useMemo(
    () => searchAgentCatalog({ connections: catalog.data?.connections ?? [], skills: catalog.data?.skills ?? [] }, query),
    [catalog.data, query],
  );
  const searchKey = query.trim();
  const showConnectors = effectiveScope === "all" || effectiveScope === "connectors";
  const showSkills = hasSkills && (effectiveScope === "all" || effectiveScope === "skills");
  const visibleConnections = showConnectors ? search.connections : [];
  const visibleSkills = showSkills ? search.skills : [];
  const visibleMatchCount = visibleConnections.length + visibleSkills.length;
  const otherTabMatchCount = effectiveScope === "connectors"
    ? search.skills.length
    : effectiveScope === "skills"
      ? search.connections.length
      : 0;

  const searchPlaceholder = effectiveScope === "skills"
    ? t("agents.permissions_search_skills_placeholder")
    : effectiveScope === "connectors" && !hasSkills
      ? t("agents.permissions_search_connectors_placeholder")
      : effectiveScope === "connectors"
        ? t("agents.permissions_search_connectors_placeholder")
        : t("agents.permissions_search_placeholder");

  const clearSearch = () => {
    setQuery("");
    searchInputRef.current?.focus({ preventScroll: true });
  };

  const header = (
    <header
      data-panel-titlebar={titlebar ? "" : undefined}
      className={cn(
        "flex shrink-0 items-center gap-1.5",
        titlebar
          ? "window-titlebar px-1 electron:titlebar-drag"
          : "h-11 border-b border-border/60 px-2.5",
      )}
    >
      <PublicPart path="agents.settings.back" value={{ label: t("common.back"), Icon: ArrowLeft, invoke: onBack }}>
        {({ label, Icon, invoke }) => (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            data-agent-settings-back
            className="rounded-lg text-muted-foreground hover:text-foreground titlebar-no-drag"
            onClick={invoke}
          >
            <Icon aria-hidden="true" className="size-4" />
          </Button>
        )}
      </PublicPart>
      <PublicPart path="agents.settings.heading" value={{ label: t("agents.permissions_settings") }}>
        {({ label }) => (
          <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{label}</h2>
        )}
      </PublicPart>
      {onClose && (
        <PublicPart path="agents.panel.close" value={{ label: t("agents.panel_close"), Icon: X, invoke: onClose }}>
          {({ label, Icon, invoke }) => (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              className="rounded-lg text-muted-foreground hover:text-foreground titlebar-no-drag"
              onClick={invoke}
            >
              <Icon aria-hidden="true" className="size-4" />
            </Button>
          )}
        </PublicPart>
      )}
    </header>
  );

  const body = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2.5 border-b border-border/60 px-3.5 pb-3 pt-3">
        <div>
          <PublicPart path="agents.settings.catalog" value={{ label: t("agents.permissions_tools") }}>
            {({ label }) => (
              <h3 className="text-[13px] font-medium text-foreground">{label}</h3>
            )}
          </PublicPart>
          {agent.role === "manager" && (
            <p className="pt-1 text-xs text-muted-foreground">
              {ownerName ? t("agents.permissions_owner_approves", { name: ownerName }) : t("agents.permissions_the_owner_approves")}
            </p>
          )}
        </div>
        {(hasCatalogItems || search.searching) && (
          <PublicPart path="agents.settings.search" value={{ label: t("agents.permissions_search_label"), placeholder: searchPlaceholder, Icon: Search, scope: effectiveScope }}>
            {({ label, placeholder, Icon }) => (
              <InputGroup className="h-8 rounded-lg border-border/80 bg-muted/30 dark:bg-muted/20">
                <InputGroupAddon align="inline-start" className="ps-2.5">
                  <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />
                </InputGroupAddon>
                <InputGroupInput
                  ref={searchInputRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && query.length > 0) {
                      event.preventDefault();
                      event.stopPropagation();
                      setQuery("");
                    }
                  }}
                  placeholder={placeholder}
                  aria-label={label}
                  data-agent-settings-search
                  className="h-8 text-[13px] placeholder:text-muted-foreground/80"
                />
                {query.length > 0 && (
                  <InputGroupAddon align="inline-end" className="pe-1.5">
                    <PublicPart path="agents.settings.search.clear" value={{ label: t("agents.permissions_search_clear"), Icon: X, invoke: clearSearch }}>
                      {({ label, Icon, invoke }) => (
                        <InputGroupButton
                          size="icon-xs"
                          aria-label={label}
                          data-agent-settings-search-clear
                          onClick={invoke}
                        >
                          <Icon aria-hidden="true" className="size-3.5" />
                        </InputGroupButton>
                      )}
                    </PublicPart>
                  </InputGroupAddon>
                )}
              </InputGroup>
            )}
          </PublicPart>
        )}
        {hasSkills && (
          <ToggleGroup
            variant="segmented"
            size="xs"
            spacing={1}
            aria-label={t("agents.permissions_tools")}
            data-agent-settings-scope
            className="w-full"
            value={[effectiveScope]}
            onValueChange={([value]) => {
              if (value === "all" || value === "connectors" || value === "skills") setScope(value);
            }}
          >
            <ToggleGroupItem value="all" data-agent-settings-scope-item="all" className="flex-1 justify-center px-2 text-xs">
              <PublicPart path="agents.settings.scope.all" value={{ label: t("agents.permissions_filter_all"), selected: effectiveScope === "all" }}>
                {({ label }) => label}
              </PublicPart>
            </ToggleGroupItem>
            <ToggleGroupItem value="connectors" data-agent-settings-scope-item="connectors" className="flex-1 justify-center gap-1 px-2 text-xs">
              <PublicPart path="agents.settings.scope.connectors" value={{ label: t("agents.permissions_connectors"), selected: effectiveScope === "connectors" }}>
                {({ label }) => (
                  <span>{label}</span>
                )}
              </PublicPart>
              <span className="tabular-nums text-[11px] text-muted-foreground">
                {search.searching ? search.connections.length : totalConnections}
              </span>
            </ToggleGroupItem>
            <ToggleGroupItem value="skills" data-agent-settings-scope-item="skills" className="flex-1 justify-center gap-1 px-2 text-xs">
              <PublicPart path="agents.settings.scope.skills" value={{ label: t("agents.permissions_skills"), selected: effectiveScope === "skills" }}>
                {({ label }) => (
                  <span>{label}</span>
                )}
              </PublicPart>
              <span className="tabular-nums text-[11px] text-muted-foreground">
                {search.searching ? search.skills.length : totalSkills}
              </span>
            </ToggleGroupItem>
          </ToggleGroup>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-4 pt-2 [scrollbar-width:thin]">
        {catalog.isPending ? <CatalogLoadingSkeleton /> : null}
        {catalog.isError && !catalog.data ? (
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <p role="status" className="text-xs text-muted-foreground">{t("agents.permissions_load_failed")}</p>
            <PublicPart path="agents.settings.retry" value={{ label: t("common.retry"), invoke: () => { void catalog.refetch(); } }}>
              {({ label, invoke }) => (
                <Button type="button" variant="ghost" size="sm" onClick={invoke}>{label}</Button>
              )}
            </PublicPart>
          </div>
        ) : null}

        {!catalog.isPending && !search.searching && totalConnections === 0 && showConnectors ? (
          <PublicPart path="agents.settings.connectors.empty" value={{ label: t("agents.permissions_no_connections") }}>
            {({ label }) => (
              <p className="px-2 py-1 text-xs text-muted-foreground">{label}</p>
            )}
          </PublicPart>
        ) : null}

        {!catalog.isPending && search.searching && visibleMatchCount === 0 ? (
          <div role="status" data-agent-settings-search-empty className="flex flex-col items-center gap-1 px-4 py-8 text-center">
            <p className="text-[13px] font-medium text-foreground">
              {effectiveScope === "connectors"
                ? t("agents.permissions_search_empty_connectors", { query: searchKey })
                : effectiveScope === "skills"
                  ? t("agents.permissions_search_empty_skills", { query: searchKey })
                  : t("agents.permissions_search_empty", { query: searchKey })}
            </p>
            <PublicPart path="agents.settings.search.hint" value={{ label: t("agents.permissions_search_empty_hint"), scope: effectiveScope }}>
              {({ label }) => (
                <p className="text-xs text-muted-foreground">{label}</p>
              )}
            </PublicPart>
            <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
              {otherTabMatchCount > 0 && (
                <PublicPart path="agents.settings.search.switchScope" value={{
                  label: effectiveScope === "connectors"
                    ? t("agents.permissions_search_show_skills", { count: otherTabMatchCount })
                    : t("agents.permissions_search_show_connectors", { count: otherTabMatchCount }),
                  scope: effectiveScope,
                  invoke: () => setScope(effectiveScope === "connectors" ? "skills" : "connectors"),
                }}>
                  {({ label, invoke }) => (
                    <Button type="button" size="sm" variant="outline" data-agent-settings-search-switch-scope onClick={invoke}>
                      {label}
                    </Button>
                  )}
                </PublicPart>
              )}
              <PublicPart path="agents.settings.search.reset" value={{ label: t("agents.permissions_search_clear"), invoke: clearSearch }}>
                {({ label, invoke }) => (
                  <Button type="button" size="sm" variant={otherTabMatchCount > 0 ? "ghost" : "outline"} onClick={invoke}>
                    {label}
                  </Button>
                )}
              </PublicPart>
            </div>
          </div>
        ) : null}

        {showConnectors && visibleConnections.length > 0 && (
          <section data-agent-connectors>
            {hasSkills && effectiveScope === "all" && (
              <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
                <PublicPart path="agents.settings.connectors.heading" value={{ label: t("agents.permissions_connectors") }}>
                  {({ label }) => (
                    <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
                  )}
                </PublicPart>
                <span className="text-[11px] tabular-nums text-muted-foreground">{visibleConnections.length}</span>
              </div>
            )}
            <div className="divide-y divide-border/50">
              {visibleConnections.map(({ connection, matchedTools, autoExpand }) => (
                <ConnectionRow
                  posting={agent.role === "owner" && connection.connectionId === "openwork" && (
                    <AgentSlackPosting
                      key={agent.agent.id}
                      runtime={runtime}
                      agentId={agent.agent.id}
                      tools={connection.tools}
                      saving={save.isPending}
                      onChange={(toolName, access) => save.mutate({ tool: { connectionId: connection.connectionId, toolName, access, connectionOff: connection.blocked } })}
                    />
                  )}
                  key={connection.connectionId}
                  connection={connection}
                  matchedTools={matchedTools}
                  autoExpand={autoExpand}
                  searchKey={searchKey}
                  collaboratorReason={collaboratorReason}
                  sentTool={sentTool?.connectionId === connection.connectionId ? { name: sentTool.toolName, message: pendingRoutineMessage(agent.owner) } : null}
                  sentConnection={sentConnection?.connectionId === connection.connectionId ? pendingRoutineMessage(agent.owner) : null}
                  onConnectionChange={(enabled) => save.mutate({ connection: { connectionId: connection.connectionId, enabled } })}
                  saving={share.isPending}
                  memberId={memberId}
                  onShare={(shared) => {
                    if (shared) setConfirm(connection);
                    else share.mutate({ connectionId: connection.connectionId, shared });
                  }}
                  onChange={(toolName, access) => save.mutate({ tool: { connectionId: connection.connectionId, toolName, access, connectionOff: connection.blocked } })}
                />
              ))}
            </div>
          </section>
        )}

        {showSkills && visibleSkills.length > 0 && (
          <section data-agent-skills className={cn(showConnectors && visibleConnections.length > 0 && "border-t border-border/60 pt-3")}>
            {effectiveScope === "all" && (
              <div className="flex items-center justify-between px-2 pb-1">
                <PublicPart path="agents.settings.skills.heading" value={{ label: t("agents.permissions_skills") }}>
                  {({ label }) => (
                    <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
                  )}
                </PublicPart>
                <span className="text-[11px] tabular-nums text-muted-foreground">{visibleSkills.length}</span>
              </div>
            )}
            <ul className="divide-y divide-border/50">
              {visibleSkills.map(({ skill, matchedInDescription }) => (
                <SkillRow
                  key={skill.id}
                  skill={skill}
                  matchedInDescription={matchedInDescription}
                  collaboratorReason={collaboratorReason}
                  onChange={(granted) => toggleSkill.mutate({ skillId: skill.id, granted })}
                />
              ))}
            </ul>
          </section>
        )}

        {!search.searching && (
          <>
            <Spend spend={agent.spend} />
            <MonthlyBudget
              owner={agent.role === "owner"}
              budget={budget}
              adminBudget={agent.spend.adminBudgetMicros}
              saving={save.isPending}
              onChange={(monthlyBudgetMicros) => save.mutate({ monthlyBudgetMicros })}
            />
            <p className="border-t border-border/60 px-2 pt-2.5 text-xs text-muted-foreground">{t("agents.permissions_next_run")}</p>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div data-agent-settings className="flex h-full min-h-0 flex-col text-foreground">
      {header}
      {titlebar ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-border bg-dls-surface shadow-[0_8px_24px_rgba(15,23,42,0.06)] dark:shadow-[0_10px_30px_rgba(0,0,0,0.45)] mac:bg-dls-surface/85 mac:backdrop-blur-2xl mac:backdrop-saturate-150">
          {body}
        </div>
      ) : body}
      <AlertDialog open={confirm !== null} onOpenChange={(open) => { if (!open) setConfirm(null); }}>
        {confirm && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("agents.permissions_share_login_title", { connection: confirm.name })}</AlertDialogTitle>
              <AlertDialogDescription>{t("agents.permissions_share_login_body", { agent: agent.agent.name, connection: confirm.name })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={() => {
                share.mutate({ connectionId: confirm.connectionId, shared: true });
                setConfirm(null);
              }}>{t("agents.permissions_share_login_confirm")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </div>
  );
}
