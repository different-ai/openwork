import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { MEMBERS, POLICIES, POLICY_LABEL, type PolicyName } from "../model";

export function Stage({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("flex min-w-0 flex-col gap-2", className)} data-stage={label}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-medium">{label}</h2>
        {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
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
    <section className="flex max-w-3xl flex-col gap-2 border-t border-border pt-4">
      <h2 className="text-sm font-medium">{title}</h2>
      <ul className="flex list-disc flex-col gap-1 pl-4 text-sm text-muted-foreground">
        {items.map((item, index) => <li key={index}>{item}</li>)}
      </ul>
    </section>
  );
}

export function StateTabs<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (value: T) => void; options: Array<{ value: T; label: string }> }) {
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={label}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {options.map((option) => (
        <Button key={option.value} type="button" size="xs" variant={option.value === value ? "default" : "outline"} aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </Button>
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
const MEMBER_TEAMS: Record<MemberName, string> = { maya: "Engineering", omar: "Finance", priya: "Engineering and Finance", sam: "Support" };
export function MemberTabs({ value, onChange, only }: { value: MemberName; onChange: (value: MemberName) => void; only?: MemberName[] }) {
  const options = MEMBER_KEYS.filter((name) => !only || only.includes(name)).map((name) => ({ value: name, label: `${MEMBERS[name].name.split(" ")[0]} · ${MEMBER_TEAMS[name]}` }));
  return <StateTabs label="Signed in as" value={value} onChange={onChange} options={options} />;
}

export function Metric({ label, today, proposed }: { label: string; today: ReactNode; proposed: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-6 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="inline-flex shrink-0 items-baseline gap-2 tabular-nums">
        <span className="text-muted-foreground line-through">{today}</span>
        <span aria-hidden="true" className="text-muted-foreground/60">→</span>
        <span className="font-semibold text-foreground">{proposed}</span>
      </span>
    </div>
  );
}
