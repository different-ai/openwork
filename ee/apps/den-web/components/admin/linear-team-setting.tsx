"use client";

import { useId, useState } from "react";
import { z } from "zod";
import { DenButton } from "../../app/(den)/_components/ui/button";
import { DenNotice } from "../../app/(den)/_components/ui/notice";
import { DenSelect } from "../../app/(den)/_components/ui/select";
import { useAdminReport } from "./use-admin-report";

const teamSchema = z.object({ id: z.string(), key: z.string(), name: z.string() });
export const linearSettingsSchema = z.object({ linearConfigured: z.boolean(), linearTeam: teamSchema.nullable() });
const teamsSchema = z.object({ teams: z.array(teamSchema) });
const parseTeams = (payload: unknown) => teamsSchema.safeParse(payload).data ?? null;

function TeamSelect({ root, current, disabled, save, id }: {
  root: string;
  current: z.infer<typeof teamSchema> | null;
  disabled: boolean;
  save: (teamId: string | null) => Promise<boolean>;
  id: string;
}) {
  const [revision, setRevision] = useState(0);
  const [choice, setChoice] = useState<string | undefined>();
  const result = useAdminReport(`${root}/linear/teams`, parseTeams, revision);
  const teams = result.data?.teams ?? [];
  const currentId = current?.id ?? "";
  const selected = choice ?? currentId;
  const canSave = !disabled && selected !== currentId && (!selected || (result.status === "ready" && teams.some(({ id }) => id === selected)));
  return <div className="space-y-2">
    <form className="flex flex-wrap items-center justify-between gap-2" onSubmit={(event) => {
      event.preventDefault();
      if (canSave) void save(selected || null).then((ok) => { if (ok) setChoice(undefined); });
    }}>
      <label htmlFor={id} className="text-sm font-medium">Linear team</label>
      <div className="flex flex-wrap items-center gap-2">
        <DenSelect id={id} value={selected} onChange={(event) => setChoice(event.target.value)}
          disabled={disabled || (!currentId && (result.status !== "ready" || !teams.length))}>
          <option value="">Use Slack for new bugs</option>
          {current && !teams.some(({ id }) => id === currentId) ? <option value={current.id}>{current.name} ({current.key})</option> : null}
          {teams.map(({ id, name, key }) => <option key={id} value={id}>{name} ({key})</option>)}
        </DenSelect>
        <DenButton type="submit" size="sm" variant="secondary" disabled={!canSave}>Save team</DenButton>
      </div>
    </form>
    {result.status !== "ready" && result.status !== "loading" ? <DenNotice presentation="inline" message="Couldn’t load Linear teams."
      action={<DenButton size="sm" variant="secondary" onClick={() => setRevision((previous) => previous + 1)}>Try again</DenButton>} /> : null}
    {result.status === "ready" && !teams.length ? <p className="text-xs text-muted-foreground">No Linear teams are available with this API key.</p> : null}
  </div>;
}

export function LinearTeamSetting({ root, settings, disabled, save }: {
  root: string;
  settings: z.infer<typeof linearSettingsSchema>;
  disabled: boolean;
  save: (teamId: string | null) => Promise<boolean>;
}) {
  const id = useId();
  if (settings.linearConfigured) return <TeamSelect root={root} current={settings.linearTeam} disabled={disabled} save={save} id={id} />;
  return <div className="space-y-1">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <label htmlFor={id} className="text-sm font-medium">Linear team</label>
      <DenSelect id={id} disabled aria-describedby={`${id}-note`}><option>Not set up</option></DenSelect>
    </div>
    <p id={`${id}-note`} className="text-sm text-muted-foreground">Set LINEAR_API_KEY on Den API to send bugs to Linear.</p>
  </div>;
}
