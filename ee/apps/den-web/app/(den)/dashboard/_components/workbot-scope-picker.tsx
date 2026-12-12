import { DenCombobox, type DenComboboxOption } from "../../_components/ui/combobox";
import { useOrgDashboard } from "../_providers/org-dashboard-provider";
import { useWorkbotTeamSettings } from "./workbot-team-settings-data";

const EVERYONE = "everyone";
const teamValue = (id: string) => `team:${id}`;

export function WorkbotScopePicker({
  teamId,
  onChange,
}: {
  teamId: string | null;
  onChange: (id: string | null) => void;
}) {
  const { orgContext } = useOrgDashboard();
  const teams = orgContext?.teams ?? [];
  const summary = useWorkbotTeamSettings(orgContext?.organization.id ?? "", teams.length > 0);
  const selectedTeam = teams.find((team) => team.id === teamId);
  const teamLabel = (name: string) => name.trim().toLowerCase() === EVERYONE ? `${name} (team)` : name;
  const settingsByTeam = new Map(summary.data?.teams.map((row) => [row.teamId, row]));
  const options: DenComboboxOption[] = [
    { value: EVERYONE, label: "Everyone" },
    ...teams
      .map((team) => {
        const settings = settingsByTeam.get(team.id);
        const changes = settings
          ? [settings.enabled, settings.model, settings.name, settings.agent]
            .filter((setting) => setting?.inherit === false).length
          : 0;
        return { value: teamValue(team.id), label: teamLabel(team.name), changes };
      })
      .sort((a, b) => Number(b.changes > 0) - Number(a.changes > 0) || a.label.localeCompare(b.label))
      .map(({ value, label, changes }) => ({
        value,
        label,
        meta: changes > 0 ? `${changes} ${changes === 1 ? "change" : "changes"}` : undefined,
      })),
  ];
  const label = "Editing settings for";
  const audience = selectedTeam ? teamLabel(selectedTeam.name) : "Everyone";

  return (
    <div
      className="sticky top-0 z-10 mb-4 grid gap-1.5 border-b border-[var(--den-shell-line)] bg-[var(--den-shell-canvas)] py-3"
      data-testid="workbot-scope-picker"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] font-medium text-[var(--dls-text-primary)]">
        <span>{teams.length > 0 ? label : `${label} ${audience}`}</span>
        {teams.length > 0 ? (
          <div className="w-60 max-w-full min-w-0">
            <DenCombobox
              ariaLabel={label}
              value={teamId === null ? EVERYONE : teamValue(teamId)}
              options={options}
              searchPlaceholder="Search teams"
              emptyLabel="No teams match"
              onChange={(value) => {
                const nextId = value === EVERYONE ? null : teams.find((team) => teamValue(team.id) === value)?.id;
                if (nextId !== undefined && nextId !== teamId) onChange(nextId);
              }}
            />
          </div>
        ) : null}
      </div>
      <p role="status" className="break-words text-[13px] text-[var(--dls-text-secondary)]">
        {selectedTeam ? `Changes here apply only to ${audience}.` : "Teams use these defaults unless they’ve made a change."}
      </p>
    </div>
  );
}
