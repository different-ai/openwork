import { DenCheckbox } from "../../_components/ui/checkbox";
import type { DenOrgScimTeamLink } from "../../_lib/den-org";

export function ScimTeamLinks({ candidates, selected, disabled, onSelect }: {
  candidates: DenOrgScimTeamLink[];
  selected: Record<string, string>;
  disabled: boolean;
  onSelect: (groupId: string, teamId: string) => void;
}) {
  if (!candidates.length) return null;
  return (
    <fieldset className="my-4 space-y-2 text-sm" disabled={disabled}>
      <legend className="font-semibold">Link existing teams</legend>
      <p className="text-gray-600">Members of each selected group will receive the existing team’s roles and access when you enable sync.</p>
      {candidates.map(link => (
        <label key={link.groupId} className="flex items-center gap-2">
          <DenCheckbox
            disabled={disabled}
            checked={selected[link.groupId] === link.teamId}
            onCheckedChange={checked => onSelect(link.groupId, checked ? link.teamId : "")}
          />
          <span>{link.name}{link.grantsOrganizationAdmin ? " (grants organization admin access)" : ""}</span>
        </label>
      ))}
    </fieldset>
  );
}
