"use client";

import type { ReactNode } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { MEMBERS, POLICIES, POLICY_LABEL, type PolicyName } from "../model";

export function Stage({ label, hint, children, className = "" }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`flex min-w-0 flex-col gap-2.5 ${className}`} data-stage={label}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-[13px] font-semibold leading-5 text-[var(--dls-text-primary)]">{label}</h2>
        {hint ? <span className="text-[12px] text-[var(--dls-text-secondary)]">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

export function Compare({ today, proposed, todayHint, proposedHint }: { today: ReactNode; proposed: ReactNode; todayHint?: ReactNode; proposedHint?: ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-start gap-6 min-[1180px]:grid-cols-2">
      <Stage label="Today" hint={todayHint}>{today}</Stage>
      <Stage label="Proposed" hint={proposedHint}>{proposed}</Stage>
    </div>
  );
}

export function Notes({ title = "What changes", items }: { title?: string; items: ReactNode[] }) {
  return (
    <section className="flex max-w-3xl flex-col gap-2 border-t border-[var(--dls-border)] pt-4">
      <h2 className="text-[13px] font-semibold leading-5 text-[var(--dls-text-primary)]">{title}</h2>
      <ul className="flex list-disc flex-col gap-1.5 pl-4 text-[13px] leading-5 text-[var(--dls-text-secondary)]">
        {items.map((item, index) => <li key={index}>{item}</li>)}
      </ul>
    </section>
  );
}

export function StateTabs<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (value: T) => void; options: Array<{ value: T; label: string }> }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className="mr-1 text-[12px] font-medium text-[var(--dls-text-secondary)]">{label}</span>
      {options.map((option) => (
        <DenButton key={option.value} type="button" size="xs" variant={option.value === value ? "primary" : "secondary"} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </DenButton>
      ))}
    </div>
  );
}

const POLICY_KEYS: PolicyName[] = ["open", "balanced", "trusting", "locked"];
const POLICY_OPTIONS = POLICY_KEYS.map((value) => ({ value, label: POLICY_LABEL[value] }));
export function PolicyTabs({ value, onChange, only }: { value: PolicyName; onChange: (value: PolicyName) => void; only?: PolicyName[] }) {
  return <StateTabs label="Organization rules" value={value} onChange={onChange} options={only ? POLICY_OPTIONS.filter((option) => only.includes(option.value)) : POLICY_OPTIONS} />;
}

export type MemberName = keyof typeof MEMBERS;
const MEMBER_KEYS: MemberName[] = ["maya", "omar", "priya", "sam"];
export const MEMBER_TEAMS: Record<MemberName, string> = { maya: "Engineering", omar: "Finance", priya: "Engineering and Finance", sam: "Support" };
export function MemberTabs({ value, onChange, only }: { value: MemberName; onChange: (value: MemberName) => void; only?: MemberName[] }) {
  const options = MEMBER_KEYS.filter((name) => !only || only.includes(name)).map((name) => ({ value: name, label: `${MEMBERS[name].name.split(" ")[0]} · ${MEMBER_TEAMS[name]}` }));
  return <StateTabs label="Member" value={value} onChange={onChange} options={options} />;
}
