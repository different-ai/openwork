import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PERSONAL_AGENT_MEMORY_MAX_LENGTH, type PersonalAgentMemory, type SetPersonalAgentMemory } from "@openwork/types/den/personal-agents";
import { ArrowLeft, Lock, X } from "lucide-react";

import { useHostSubmit } from "@/react-app/kernel/modules/host-submit";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { DenApiError } from "@/app/lib/den";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { currentLocale, t } from "@/i18n";
import { cn } from "@/lib/utils";

import type { AgentsRuntime } from "./agents-runtime";
import { agentMemoryKey } from "./use-agents";

export function useAgentMemory(runtime: AgentsRuntime, agentId: string) {
  return useQuery({
    queryKey: agentMemoryKey(runtime, agentId),
    queryFn: () => runtime.client.getPersonalAgentMemory(runtime.organizationId, agentId),
    refetchOnMount: "always",
  });
}

export function agentMemoryUpdatedLine(memory: Pick<PersonalAgentMemory, "updatedAt" | "updatedBy">, now: number): string | null {
  if (memory.updatedAt === null) return null;
  const minutes = Math.floor(Math.max(0, now - Date.parse(memory.updatedAt)) / 60_000);
  const time = new Intl.RelativeTimeFormat(currentLocale(), { numeric: "auto" });
  const when = minutes < 1 ? time.format(0, "second") : minutes < 60 ? time.format(-minutes, "minute")
    : minutes < 1440 ? time.format(-Math.floor(minutes / 60), "hour") : time.format(-Math.floor(minutes / 1440), "day");
  if (!memory.updatedBy) return t("agents.memory_updated_agent", { when });
  return t("agents.memory_updated_person", { name: memory.updatedBy.name || t("agents.memory_teammate"), when });
}

export function isAgentMemoryConflict(error: unknown): boolean {
  return error instanceof DenApiError && error.status === 409 && error.code === "personal_agent_memory_conflict";
}

export function AgentRoutineHistory({ routines }: Pick<PersonalAgentMemory, "routines">) {
  if (!routines.length) return null;
  return <section className="space-y-3 border-t border-border/60 pt-3">
    <div className="space-y-0.5">
      <PublicPart path="agents.memory.history" value={{ label: t("agents.memory_routine_history") }}>
        {({ label }) => (
          <h3 className="text-[13px] font-medium text-foreground">{label}</h3>
        )}
      </PublicPart>
      <p className="text-xs text-muted-foreground">{t("agents.memory_routine_private")}</p>
    </div>
    {routines.map((routine) => <div key={routine.routineId} data-agent-routine-state={routine.name} className="space-y-1">
      <p className="text-[13px] font-medium text-foreground">{routine.name}</p>
      <p className="whitespace-pre-wrap wrap-anywhere text-[13px] text-muted-foreground">{routine.state}</p>
    </div>)}
  </section>;
}

export function AgentMemoryView({ runtime, agentId, isOwner, query, onBack, onClose, titlebar }: {
  runtime: AgentsRuntime;
  agentId: string;
  isOwner: boolean;
  query: ReturnType<typeof useAgentMemory>;
  onBack: () => void;
  onClose?: () => void;
  titlebar?: boolean;
}) {
  const queryClient = useQueryClient();
  const submit = useHostSubmit();
  const [draft, setDraft] = useState<SetPersonalAgentMemory | null>(null);
  const notesId = useId();
  const countId = useId();
  const key = agentMemoryKey(runtime, agentId);
  const memory = query.data;
  const updated = memory && agentMemoryUpdatedLine(memory, Date.now());
  const save = useMutation({
    mutationFn: (input: SetPersonalAgentMemory) => runtime.client.setPersonalAgentMemory(runtime.organizationId, agentId, input),
    onSuccess: (next) => {
      queryClient.setQueryData(key, next);
      setDraft(null);
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const conflict = isAgentMemoryConflict(save.error);
  const reload = async () => {
    const result = await query.refetch();
    if (!result.isSuccess) return;
    if (conflict) {
      setDraft((current) => current && { ...current, expectedVersion: result.data.version });
      save.reset();
    }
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
      <PublicPart path="agents.memory.back" value={{ label: t("agents.memory_back"), Icon: ArrowLeft, invoke: onBack }}>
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
      <PublicPart path="agents.memory.heading" value={{ label: t("agents.memory_title") }}>
        {({ label }) => (
          <h2 className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">{label}</h2>
        )}
      </PublicPart>
      {memory?.canEdit && !draft && (
        <PublicPart path="agents.memory.edit" value={{ label: t("agents.memory_edit"), invoke: () => setDraft({ notes: memory.notes, expectedVersion: memory.version }) }}>
          {({ label, invoke }) => (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-agent-memory-edit
              className="h-7 px-2 text-xs titlebar-no-drag"
              onClick={invoke}
            >
              {label}
            </Button>
          )}
        </PublicPart>
      )}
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
    <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-3.5 pb-4 pt-3 [scrollbar-width:thin]">
      <p className="text-xs text-muted-foreground">{t("agents.memory_shared")}</p>
      {query.isPending && <Skeleton className="h-20 w-full rounded-lg" />}
      {query.isError && <div className="flex items-center gap-2">
        <p role="status" className="text-xs text-muted-foreground">{t("agents.memory_load_failed")}</p>
        {!conflict && <PublicPart path="agents.memory.reload" value={{ label: t("agents.memory_reload"), conflict, disabled: false }}>
          {({ label }) => <Button type="button" size="sm" variant="ghost" onClick={() => void reload()}>{label}</Button>}
        </PublicPart>}
      </div>}
      {memory && <>
        {draft && memory.canEdit ? <PublicPart path="agents.memory.form" value={{ busy: save.isPending, conflict }}>
          <form className="flex flex-col gap-2" onSubmit={(event) => {
            event.preventDefault();
            if (!submit.accepts(event)) return;
            if (!conflict && !save.isPending && draft.notes.length <= PERSONAL_AGENT_MEMORY_MAX_LENGTH) save.mutate(draft);
          }}>
            <PublicPart path="agents.memory.notes" value={{ label: t("agents.memory_notes"), readOnly: save.isPending }}>
              {({ label, readOnly }) => (
                <><label className="text-[13px] font-medium text-foreground" htmlFor={notesId}>{label}</label>
                <Textarea id={notesId} aria-describedby={countId} data-agent-memory-input className="min-h-32 text-[13px]" value={draft.notes} maxLength={PERSONAL_AGENT_MEMORY_MAX_LENGTH} readOnly={readOnly} onChange={(event) => setDraft({ ...draft, notes: event.currentTarget.value })} /></>
              )}
            </PublicPart>
            <p id={countId} className="text-xs tabular-nums text-muted-foreground">{t("agents.memory_count", { count: draft.notes.length, max: PERSONAL_AGENT_MEMORY_MAX_LENGTH })}</p>
            {conflict ? <div className="space-y-1">
              <p role="alert" className="text-xs text-destructive">{t("agents.memory_conflict")}</p>
              <PublicPart path="agents.memory.reload" value={{ label: t("agents.memory_reload"), conflict, disabled: query.isFetching }}>
                {({ label, disabled }) => (
                  <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => void reload()}>{label}</Button>
                )}
              </PublicPart>
            </div> : save.isError && <p role="alert" className="text-xs text-destructive">{t("agents.memory_save_failed")}</p>}
            <div className="flex items-center gap-2">
              <PublicPart path="agents.memory.save" value={{ disabled: conflict || save.isPending, conflict }}>
                {({ disabled }) => (
                  <Button ref={submit.button} type="submit" size="sm" data-agent-memory-save disabled={disabled}>{t("agents.memory_save")}</Button>
                )}
              </PublicPart>
              <PublicPart path="agents.memory.cancel" value={{ label: t("agents.memory_cancel"), disabled: save.isPending }}>
                {({ label, disabled }) => (
                  <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => { save.reset(); setDraft(null); }}>{label}</Button>
                )}
              </PublicPart>
            </div>
          </form>
        </PublicPart> : <p data-agent-memory-notes className="whitespace-pre-wrap wrap-anywhere text-[13px] text-foreground">{memory.notes ||
          <PublicPart path="agents.memory.empty" value={{ label: t("agents.memory_empty") }}>{({ label }) => label}</PublicPart>}</p>}
        {updated && <p className="text-xs text-muted-foreground">{updated}</p>}
        {!memory.canEdit && <p className="flex items-start gap-2 text-xs text-muted-foreground"><Lock aria-hidden="true" className="size-4 shrink-0" />{t("agents.memory_readonly")}</p>}
        {isOwner && <AgentRoutineHistory routines={memory.routines} />}
      </>}
    </div>
  );

  return (
    <section data-agent-memory className="flex h-full min-h-0 flex-col text-foreground">
      {header}
      {titlebar ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-border bg-dls-surface shadow-[0_8px_24px_rgba(15,23,42,0.06)] dark:shadow-[0_10px_30px_rgba(0,0,0,0.45)] mac:bg-dls-surface/85 mac:backdrop-blur-2xl mac:backdrop-saturate-150">
          {body}
        </div>
      ) : body}
    </section>
  );
}
