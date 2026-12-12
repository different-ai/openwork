"use client";

import { Lock } from "lucide-react";
import { useId, useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenTable, type DenTableColumn } from "../../../(den)/_components/ui/table";
import { Notes, Stage } from "../_kit/case-layout";
import { DenFrame } from "../_kit/den-frame";
import { PolicyDialRow } from "../_kit/policy-dial";
import { TryRequest } from "../_kit/try-request";
import { defineCase } from "../case";
import {
  CHAT, MEMBERS, PLACES, POLICIES, SECRETS, DIAL_LABEL, grantFor, line, orgBound,
  placeAction, placeName, resolve, type Member, type OrgPolicy, type Rule, type Use,
} from "../model";

const dials = ["ask_every_time", "member_always", "pre_approved"] as const;
type RunDial = (typeof dials)[number];
const dialLabels: Record<RunDial, string> = {
  ask_every_time: "Wait for the member",
  member_always: "Only admin-allowed routes",
  pre_approved: "Include member approvals",
};
const dialState: Record<RunDial, string> = {
  ask_every_time: "Every non-blocked routine pauses until its owner answers.",
  member_always: "Only routes allowed without asking by an admin can run unattended. Member standing approvals wait.",
  pre_approved: "Admin-allowed routes and the owner’s standing approvals can run without waiting.",
};

type Routine = {
  id: string;
  name: string;
  owner: keyof typeof MEMBERS;
  secret: keyof typeof SECRETS;
  place: keyof typeof PLACES;
  lastRun: string;
  waited?: number;
};

const routines: Routine[] = [
  { id: "inventory", name: "Summarize cloud inventory", owner: "maya", secret: "freestyle", place: "summarize", lastRun: "Today at 8:00 AM" },
  { id: "deploy", name: "Deploy to staging", owner: "maya", secret: "github", place: "deploy", lastRun: "Today at 8:15 AM" },
  { id: "metrics", name: "Send cloud metrics", owner: "maya", secret: "freestyle", place: "unknownApi", lastRun: "Today at 8:30 AM", waited: 3 },
  { id: "support", name: "List support environments", owner: "sam", secret: "freestyle", place: "listVms", lastRun: "Yesterday at 4:00 PM" },
];

const trusting = POLICIES.trusting;
const unattendedChat = { ...CHAT, grants: [] };
const standingApprovals: Partial<Record<Routine["owner"], Member["grants"]>> = {
  maya: grantFor({ secrets: [SECRETS.github], place: PLACES.deploy }, "workspace", CHAT),
};
const secondary = "text-[var(--dls-text-secondary)]";

const waitRule = (rule: Rule): Rule => rule.dial === "pre_approved" ? { ...rule, dial: "ask_every_time" } : rule;
const waitPolicy: OrgPolicy = {
  ...trusting,
  everyone: trusting.everyone.map(waitRule),
  teams: trusting.teams.map((team) => ({ ...team, rules: team.rules.map(waitRule) })),
};

function buildUse(routine: Routine): Use {
  return { secrets: [SECRETS[routine.secret]], place: PLACES[routine.place], unattended: true };
}

function evaluate(routine: Routine, dial: RunDial) {
  const use = buildUse(routine);
  const owner = MEMBERS[routine.owner];
  const policy = dial === "ask_every_time" ? waitPolicy : trusting;
  const includeApprovals = dial === "pre_approved";
  return resolve({
    policy,
    use,
    chat: unattendedChat,
    member: {
      ...owner,
      askAnyway: includeApprovals ? owner.askAnyway : [],
      grants: includeApprovals
        ? [...owner.grants, ...(standingApprovals[routine.owner] ?? [])]
        : [],
    },
  });
}

type RoutineRow = Routine & { outcome: ReturnType<typeof evaluate> };

function routeFor(routine: Routine) {
  const owner: Member = MEMBERS[routine.owner];
  const use = buildUse(routine);
  const bound = orgBound(trusting, owner, use);
  if (bound.dial === "pre_approved") return { bound, policy: trusting, existing: true };

  const place = use.place.kind === "program" ? `program:${line(use.place.command)}` : `site:${placeName(use.place)}`;
  const rule: Rule = { id: `routine-route-${routine.id}`, secret: SECRETS[routine.secret].name, place, dial: "pre_approved" };
  const team = trusting.teams.find((entry) => bound.by.layer === "team" ? entry.name === bound.by.name : owner.teamIds.includes(entry.id));
  const policy: OrgPolicy = team
    ? { ...trusting, teams: trusting.teams.map((entry) => entry.id === team.id ? { ...entry, rules: [...entry.rules, rule] } : entry) }
    : { ...trusting, everyone: [...trusting.everyone, rule] };
  return { bound: orgBound(policy, owner, use), policy, existing: false };
}

function AutomationsCase() {
  const [dial, setDial] = useState<RunDial>("pre_approved");
  const [selected, setSelected] = useState<Routine | null>(null);
  const routeId = useId();
  const rows = routines.map((routine) => ({ ...routine, outcome: evaluate(routine, dial) }));
  const route = selected ? routeFor(selected) : null;
  const trial = selected ?? routines[2];
  const previewPolicy = dial === "ask_every_time" ? waitPolicy : (route?.policy ?? trusting);

  const columns: DenTableColumn<RoutineRow>[] = [
    { key: "routine", header: "Routine", width: "24%", render: ({ name }) => <span className="font-medium">{name}</span> },
    { key: "owner", header: "Owner", width: "13%", render: ({ owner }) => <span className="whitespace-nowrap">{MEMBERS[owner].name}</span> },
    { key: "secret", header: "Secret", width: "21%", render: ({ secret }) => <code className="whitespace-nowrap font-mono text-[12px]">{SECRETS[secret].name}</code> },
    { key: "lastRun", header: "Last run", width: "18%", render: ({ lastRun }) => <span className={`whitespace-nowrap ${secondary}`}>{lastRun}</span> },
    { key: "state", header: "State", width: "24%", render: (row) => {
      const { outcome } = row;
      const isSelected = selected?.id === row.id;
      if (outcome.result === "blocked") {
        return <span className={`flex items-start gap-1.5 ${secondary}`}><Lock className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />{outcome.summary}</span>;
      }
      if (outcome.waiting) {
        return (
          <div className="flex flex-col items-start gap-0.5">
            <span className="font-medium">{row.waited ? `Waited ${row.waited} times this week` : `Waits for ${MEMBERS[row.owner].name.split(" ")[0]}`}</span>
            <DenButton
              variant="plain"
              size="inline"
              className={`h-auto! w-fit py-0.5 underline underline-offset-2 ${isSelected ? "font-medium text-[var(--dls-text-primary)]!" : secondary}`}
              aria-label={`${isSelected ? "Hide" : "Review"} route for ${row.name}`}
              aria-expanded={isSelected}
              aria-controls={routeId}
              onClick={() => setSelected((current) => current?.id === row.id ? null : row)}
            >
              {isSelected ? "Reviewing route below" : "Review route"}
            </DenButton>
          </div>
        );
      }
      return <span>Runs without waiting</span>;
    } },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <Stage label="Proposed">
        <DenFrame scope="everyone" tab="Private values">
          <section aria-label="Routines and unattended runs" className="flex min-w-0 flex-col gap-5">
            <div>
              <h3 className="text-[16px] font-semibold tracking-tight">Routines and unattended runs</h3>
              <PolicyDialRow label="When nobody is there to approve" value={dial} state={dialState[dial]}
                dials={[...dials]} dialLabels={dialLabels} onChange={(value) => {
                  const next = dials.find((position) => position === value);
                  if (next) { setDial(next); setSelected(null); }
                }} />
            </div>
            <div className="min-w-0 border-y border-[var(--dls-border)] [&_table]:min-w-[740px]">
              <DenTable
                columns={columns}
                rows={rows}
                density="compact"
                getRowKey={({ id }) => id}
                rowClassName="has-[[aria-expanded=true]]:bg-[var(--dls-hover)]"
              />
            </div>
            <div id={routeId} className="flex min-w-0 flex-col gap-3">
              {selected && route ? (
                <div className="flex flex-wrap items-start justify-between gap-3 border-l-2 border-[var(--dls-accent)] pl-3 text-[13px]" aria-live="polite">
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-medium">
                      {route.existing ? "Existing route" : "Proposed route"} for {selected.name}
                    </p>
                    <p className={secondary}>
                      {route.bound.by.name}: <code className="whitespace-nowrap font-mono text-[12px]">{SECRETS[selected.secret].name}</code>{" "}
                      {PLACES[selected.place].kind === "program" ? "in this routine’s program" : `to ${placeAction(PLACES[selected.place])}`} — {DIAL_LABEL[route.bound.dial]}.
                    </p>
                    <p className={`text-[12px] ${secondary}`}>
                      {dial === "ask_every_time"
                        ? "Still pauses while “Wait for the member” is selected."
                        : "Runs without waiting under the proposed route below."}
                    </p>
                  </div>
                  <DenButton variant="ghost" size="xs" onClick={() => setSelected(null)}>Close review</DenButton>
                </div>
              ) : (
                <p className={`text-[12px] ${secondary}`}>
                  Showing <span className="font-medium text-[var(--dls-text-primary)]">{trial.name}</span> ({trial.waited ? `waited ${trial.waited} times this week` : "unattended run"})
                </p>
              )}
              <TryRequest
                key={`${selected?.id ?? "initial"}-${dial}`}
                policy={previewPolicy}
                defaultMember={trial.owner}
                defaultSecret={trial.secret}
                defaultPlace={trial.place}
                unattended
              />
            </div>
          </section>
        </DenFrame>
      </Stage>
      <Notes items={[
        "Advance approval keeps a scheduled run from pausing when nobody is there to answer.",
        "A routine never gets more access than its owner could approve.",
        "A waiting run links directly to a route preview that tests unblocking it before saving.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-automations",
  group: "Rules",
  title: "Routines and unattended runs",
  summary: "What a scheduled routine may use when nobody is there to approve.",
  built: true,
  Component: AutomationsCase,
});
