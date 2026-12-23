import type { ToolPermissionAccess } from "@openwork/types/den/tool-permissions";
import { DenButton } from "../../../_components/ui/button";
import { accessChoices, accessLabels } from "./model";

export type AccessChoice = (typeof accessChoices)[number];

export function AccessChoiceGroup({ label, describedBy, pressed, defaultLabel, disabled, onChoose }: {
  label: string;
  describedBy?: string;
  pressed: AccessChoice;
  defaultLabel: string;
  disabled: (choice: AccessChoice) => boolean;
  onChoose: (rule: ToolPermissionAccess | null) => void;
}) {
  return <div role="group" aria-label={label} aria-describedby={describedBy}
    className="grid w-full grid-cols-[minmax(7rem,1.55fr)_repeat(3,minmax(0,1fr))] rounded-lg bg-[var(--dls-hover)] p-0.5">
    {accessChoices.map((choice) => <DenButton key={choice} size="inline" data-tool-access={choice} data-tool-default={choice === "default" ? "" : undefined}
      aria-pressed={pressed === choice} variant={pressed === choice ? "plain" : "ghost"}
      className="aria-pressed:bg-[var(--dls-surface)] focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--dls-accent)] motion-reduce:transition-none"
      disabled={disabled(choice)}
      onClick={() => { if (choice !== pressed) onChoose(choice === "default" ? null : choice); }}>
      {choice === "default" ? defaultLabel : accessLabels[choice]}
    </DenButton>)}
  </div>;
}
