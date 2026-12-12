"use client";

import { Lock, LockOpen } from "lucide-react";
import { useId, useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenChip } from "../../../(den)/_components/ui/chip";
import { DenSegmented } from "../../../(den)/_components/ui/segmented";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../(den)/_components/ui/tooltip";
import { ScopeChip, UseEveryonesButton } from "../../../(den)/dashboard/_components/scoped-setting";
import { DEFAULT_DIAL, DIALS, DIAL_MEANS, DIAL_SHORT, type Dial } from "../model";
import { Stage } from "./case-layout";
import type { PolicyDialRowProps } from "./contracts";

export function PolicyDialRow({
  label,
  state,
  value,
  inherited,
  onChange,
  locked = false,
  onLockedChange,
  lockedBy,
  dials = DIALS,
  dialLabels,
  editable = true,
  testId = "prototype-policy-dial",
}: PolicyDialRowProps) {
  const lockId = useId();
  const effective = value ?? inherited?.dial ?? DEFAULT_DIAL;
  const usesInherited = inherited !== undefined && value === null;
  const dialDisabled = !editable || !!lockedBy || !onChange;
  const options = DIALS.filter((dial) => dials.includes(dial)).map((dial) => ({
    value: dial,
    label: dialLabels?.[dial] ?? DIAL_SHORT[dial],
    disabled: dialDisabled,
  }));

  const lockTooltip = locked
    ? "Locked. Teams and members below can't change this rule."
    : "Lock this rule so teams and members below can't change it.";

  return (
    <div className="py-3.5" data-testid={testId} data-dial={effective}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 sm:flex-nowrap">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium leading-5 text-[var(--dls-text-primary)]">{label}</p>
          <p className="mt-0.5 text-[12px] leading-[18px] text-[var(--dls-text-secondary)]">{state ?? DIAL_MEANS[effective]}</p>
        </div>
        {inherited ? (
          <div className="flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 sm:justify-end" data-testid={`${testId}-source`}>
            {usesInherited ? (
              <DenChip tone="neutral" className="min-w-0 max-w-56" title={`Uses ${inherited.from}'s`} data-scope-chip="everyone">
                <span className="truncate">Uses {inherited.from}&apos;s</span>
              </DenChip>
            ) : (
              <>
                <ScopeChip scope={{ kind: "team", teamId: "team", teamName: "this team" }} changed />
                <UseEveryonesButton settingLabel={label} disabled={dialDisabled} onClick={() => onChange?.(null)} />
              </>
            )}
          </div>
        ) : null}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-2" role={lockedBy ? "group" : undefined} aria-describedby={lockedBy ? lockId : undefined}>
        <DenSegmented
          aria-label={label}
          value={effective}
          options={options}
          onChange={(dial) => onChange?.(dial)}
          className={[
            "max-w-full flex-wrap items-stretch gap-0.5 rounded-lg p-1 sm:flex-nowrap",
            dialDisabled
              ? "bg-[var(--dls-hover)]/75 [&>button]:text-[var(--dls-text-secondary)]/45 [&>button[aria-checked=true]]:bg-[var(--dls-surface)]/80 [&>button[aria-checked=true]]:text-[var(--dls-text-secondary)] [&>button[aria-checked=true]]:ring-1 [&>button[aria-checked=true]]:ring-inset [&>button[aria-checked=true]]:ring-[var(--dls-border)] [&>button[aria-checked=true]]:shadow-none"
              : usesInherited
                ? "bg-[var(--dls-hover)]/80 [&>button]:text-[var(--dls-text-secondary)] [&>button:hover]:text-[var(--dls-text-primary)] [&>button[aria-checked=true]]:border [&>button[aria-checked=true]]:border-dashed [&>button[aria-checked=true]]:border-[var(--dls-text-secondary)]/40 [&>button[aria-checked=true]]:bg-[var(--dls-surface)]/80 [&>button[aria-checked=true]]:text-[var(--dls-text-primary)]/85 [&>button[aria-checked=true]]:shadow-none"
                : "bg-[var(--dls-hover)] [&>button]:text-[var(--dls-text-secondary)] [&>button:hover]:text-[var(--dls-text-primary)] [&>button[aria-checked=true]]:bg-[var(--dls-surface)] [&>button[aria-checked=true]]:text-[var(--dls-text-primary)] [&>button[aria-checked=true]]:shadow-[0_1px_2px_0_rgba(15,23,42,0.08)] [&>button[aria-checked=true]]:ring-1 [&>button[aria-checked=true]]:ring-black/[0.05]",
            "[&>button]:min-w-0 [&>button]:px-2.5 [&>button]:py-1 [&>button]:leading-4 [&>button]:break-words sm:[&>button]:whitespace-nowrap",
          ].join(" ")}
        />
        {editable && onLockedChange ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <DenButton
                  variant="ghost"
                  size="xs"
                  icon={locked ? Lock : LockOpen}
                  disabled={!!lockedBy}
                  aria-pressed={locked}
                  className={
                    locked
                      ? "bg-[var(--dls-hover)] text-[var(--dls-text-primary)] hover:bg-[var(--dls-hover)]"
                      : "text-[var(--dls-text-secondary)] hover:text-[var(--dls-text-primary)]"
                  }
                  onClick={() => onLockedChange(!locked)}
                />
              }
            >
              {locked ? "Locked" : "Lock"}
            </TooltipTrigger>
            <TooltipContent>{lockTooltip}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {lockedBy ? (
        <p id={lockId} className="mt-2 flex items-center gap-1.5 text-[12px] leading-4 text-[var(--dls-text-secondary)]">
          <Lock className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden="true" />
          Locked by {lockedBy}.
        </p>
      ) : null}
    </div>
  );
}

export function Preview() {
  const label = "Give private values to programs";
  const inherited = { dial: "member_chat", from: "Everyone" } as const;
  const [everyone, setEveryone] = useState<Dial | null>("member_always");
  const [locked, setLocked] = useState(false);
  const [team, setTeam] = useState<Dial | null>(null);
  const [changedTeam, setChangedTeam] = useState<Dial | null>("pre_approved");
  const [automation, setAutomation] = useState<Dial | null>("ask_every_time");

  return (
    <div className="flex max-w-2xl flex-col gap-4 divide-y divide-[var(--dls-border)]">
      <Stage label="Everyone">
        <PolicyDialRow label={label} value={everyone} onChange={setEveryone} locked={locked} onLockedChange={setLocked} />
      </Stage>
      <Stage label="Team using Everyone’s rule" className="pt-4">
        <PolicyDialRow label={label} value={team} inherited={inherited} onChange={setTeam} />
      </Stage>
      <Stage label="Team with its own rule" className="pt-4">
        <PolicyDialRow label={label} value={changedTeam} inherited={inherited} onChange={setChangedTeam} />
      </Stage>
      <Stage label="Locked from above" className="pt-4">
        <PolicyDialRow label={label} value={null} inherited={inherited} lockedBy="Everyone" />
      </Stage>
      <Stage label="Three steps" className="pt-4">
        <PolicyDialRow
          label="When nobody is there to approve"
          value={automation}
          onChange={setAutomation}
          dials={["ask_every_time", "member_always", "pre_approved"]}
          dialLabels={{
            ask_every_time: "Wait for the member",
            member_always: "Use the member's approvals",
            pre_approved: "Use only routes allowed in advance",
          }}
        />
      </Stage>
      <Stage label="Read only" className="pt-4">
        <PolicyDialRow label={label} value="ask_every_time" editable={false} onLockedChange={setLocked} />
      </Stage>
    </div>
  );
}
