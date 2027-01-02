"use client";

import { Lock } from "lucide-react";
import { useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenSwitch } from "../../../(den)/_components/ui/switch";
import { Notes, Stage, StateTabs, MEMBER_TEAMS } from "../_kit/case-layout";
import { DenFrame } from "../_kit/den-frame";
import { PolicyDialRow } from "../_kit/policy-dial";
import { TryRequest } from "../_kit/try-request";
import { defineCase } from "../case";
import {
  DEFAULT_DIAL, DIAL_LABEL, DIAL_MEANS, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS, TEAMS,
  host, orgBound, type Dial, type OrgPolicy, type Rule, type Use,
} from "../model";

const KINDS = ["programs", "requests", "websites"] as const;
type Kind = (typeof KINDS)[number];
type TeamId = (typeof TEAMS)[keyof typeof TEAMS];
type Scope = "everyone" | TeamId;
type Table = {
  everyone: Record<Kind, Dial>;
  locks: Record<Kind, boolean>;
  teams: Record<TeamId, Record<Kind, Dial | null>>;
};

const TEAM_IDS: readonly TeamId[] = [TEAMS.engineering, TEAMS.finance, TEAMS.support];
const TEAM_LABELS: Record<TeamId, string> = {
  [TEAMS.engineering]: "Engineering",
  [TEAMS.finance]: "Finance",
  [TEAMS.support]: "Support",
};
const scopeOptions: { value: Scope; label: string }[] = [
  { value: "everyone", label: "Everyone" },
  ...TEAM_IDS.map((id) => ({ value: id, label: TEAM_LABELS[id] })),
];
const labels = { programs: "Programs", requests: "Requests", websites: "Pages in the browser" };
const balanced = orgBound(POLICIES.balanced, MEMBERS.maya, FIRST_USE).dial;
const initial: Table = {
  everyone: { programs: balanced, requests: balanced, websites: balanced },
  locks: { programs: false, requests: false, websites: false },
  teams: {
    [TEAMS.engineering]: { programs: "pre_approved", requests: null, websites: null },
    [TEAMS.finance]: { programs: "ask_every_time", requests: "ask_every_time", websites: "ask_every_time" },
    [TEAMS.support]: { programs: "blocked", requests: null, websites: null },
  },
};
const examples: Record<Kind, Use> = {
  programs: FIRST_USE,
  requests: { secrets: [SECRETS.freestyle], place: PLACES.freestyleApi },
  websites: { secrets: [SECRETS.payroll], place: PLACES.payrollPage },
};
const devRoute = POLICIES.trusting.teams.find(({ id }) => id === TEAMS.engineering)?.rules
  .find(({ place, dial }) => place === "programs" && dial === "pre_approved");
const devSource = devRoute?.secret ?? SECRETS.freestyle.name;
const devLabel = `Dev keys from ${SECRETS.freestyle.source.store}`;
const requestHosts = [...new Set(Object.values(PLACES).flatMap((place) => place.kind === "request" ? [host(place.url)] : []))];
const matchers: Record<Kind, string[]> = {
  programs: ["programs"],
  requests: requestHosts.map((hostname) => `site:${hostname}`),
  websites: ["pages"],
};

function toPolicy(table: Table): OrgPolicy {
  function rulesFor(scope: Scope): Rule[] {
    return KINDS.flatMap((kind) => {
      const dial = scope === "everyone" ? table.everyone[kind] : table.teams[scope][kind];
      if (dial === null) return [];
      const isDevRoute = scope === TEAMS.engineering && kind === "programs";
      return matchers[kind].map((place) => ({
        id: `${scope}-${kind}-${place}`,
        secret: isDevRoute ? devSource : "*",
        place,
        dial,
        locked: scope === "everyone" && table.locks[kind],
        ...(isDevRoute ? { note: `${devLabel}.` } : {}),
      }));
    });
  }
  return {
    name: POLICIES.balanced.name,
    everyone: rulesFor("everyone"),
    teams: TEAM_IDS.map((id) => ({ id, name: TEAM_LABELS[id], rules: rulesFor(id) })),
  };
}

function TeamOverride() {
  const [scope, setScope] = useState<Scope>(TEAMS.engineering);
  const [draft, setDraft] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [undo, setUndo] = useState<Table | null>(null);
  const [replay, setReplay] = useState(0);
  const policy = toPolicy(draft);
  const scopeName = scopeOptions.find(({ value }) => value === scope)?.label ?? "Everyone";
  const edits = KINDS.reduce((count, kind) => count
    + Number(draft.everyone[kind] !== saved.everyone[kind])
    + Number(draft.locks[kind] !== saved.locks[kind])
    + TEAM_IDS.filter((id) => draft.teams[id][kind] !== saved.teams[id][kind]).length, 0);

  function isOverruled(team: TeamId, kind: Kind) {
    return draft.teams[team][kind] !== null
      && orgBound(policy, { ...MEMBERS.priya, teamIds: [team] }, examples[kind]).by.layer === "org";
  }
  const conflictItems = TEAM_IDS.flatMap((id) =>
    KINDS.filter((kind) => isOverruled(id, kind)).map((kind) => `${labels[kind]} in ${TEAM_LABELS[id]}`),
  );
  const priya = orgBound(policy, MEMBERS.priya, FIRST_USE);
  const bothPriyaTeamsSet = draft.teams[TEAMS.engineering].programs !== null && draft.teams[TEAMS.finance].programs !== null;

  function changeDial(kind: Kind, dial: Dial | null) {
    setDraft((current) => scope === "everyone"
      ? { ...current, everyone: { ...current.everyone, [kind]: dial ?? DEFAULT_DIAL } }
      : { ...current, teams: { ...current.teams, [scope]: { ...current.teams[scope], [kind]: dial } } });
  }

  function setEveryoneLock(kind: Kind, locked: boolean) {
    setDraft((current) => ({ ...current, locks: { ...current.locks, [kind]: locked } }));
  }

  function replayCase() {
    setScope(TEAMS.engineering);
    setDraft(initial);
    setSaved(initial);
    setUndo(null);
    setReplay((key) => key + 1);
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Stage label="Proposed" hint={<DenButton variant="ghost" size="xs" onClick={replayCase}>Replay case</DenButton>}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StateTabs label="Scope" value={scope} onChange={setScope} options={scopeOptions} />
          <label className="flex items-center gap-2 text-[12px] text-[var(--dls-text-secondary)]">
            <DenSwitch size="sm" aria-label="Everyone locks Programs" checked={draft.locks.programs}
              onChange={(locked) => setEveryoneLock("programs", locked)} />
            <span className="inline-flex items-center gap-1">
              {draft.locks.programs ? <Lock className="size-3 shrink-0" strokeWidth={1.5} aria-hidden /> : null}
              Everyone locks Programs
            </span>
          </label>
        </div>
        <DenFrame
          scope={scope === "everyone" ? "everyone" : { team: scopeName }}
          dirty={edits > 0}
          dirtyLabel={`${edits} ${edits === 1 ? "change" : "changes"}`}
          onSave={() => { setUndo(saved); setSaved(draft); }}
          onDiscard={() => setDraft(saved)}
          saved={undo ? "Saved just now" : undefined}
          onUndo={undo ? () => { setSaved(undo); setDraft(undo); setUndo(null); } : undefined}
        >
          <div className="divide-y divide-[var(--dls-border)]">
            {KINDS.map((kind) => {
              const everyone = orgBound(policy, { ...MEMBERS.priya, teamIds: [] }, examples[kind]);
              const configured = scope === "everyone" ? draft.everyone[kind] : draft.teams[scope][kind];
              const overridden = scope !== "everyone" && isOverruled(scope, kind);
              const effective = scope === "everyone" ? everyone
                : orgBound(policy, { ...MEMBERS.priya, teamIds: [scope] }, examples[kind]);
              const devOnly = scope === TEAMS.engineering && kind === "programs" && configured !== null;
              const rowState = (() => {
                if (overridden && configured !== null) {
                  return (
                    <>
                      Everyone’s lock overrides this team’s “{DIAL_LABEL[configured]}”{devOnly ? ` for dev keys from ${SECRETS.freestyle.source.store}` : ""}.{" "}
                      {effective.dial === "blocked" ? `Blocked by ${effective.by.name}.` : DIAL_MEANS[effective.dial]}
                    </>
                  );
                }
                if (scope === "everyone" && everyone.locked) {
                  return (
                    <span className="inline-flex items-center gap-1">
                      <Lock className="size-3 shrink-0" strokeWidth={1.5} aria-hidden />
                      {everyone.dial === "blocked"
                        ? `Blocked by ${everyone.by.name}. Teams can’t loosen this.`
                        : everyone.dial === "pre_approved"
                          ? "Runs without asking. Locked — members can’t opt into prompts."
                          : `${DIAL_MEANS[everyone.dial]} Locked — teams can’t loosen this.`}
                    </span>
                  );
                }
                if (effective.dial === "blocked") {
                  return (
                    <span className="inline-flex items-center gap-1">
                      <Lock className="size-3 shrink-0" strokeWidth={1.5} aria-hidden />
                      Blocked by {effective.by.name}.
                    </span>
                  );
                }
                if (devOnly) {
                  return configured === "pre_approved"
                    ? `${devLabel} run without asking in programs; members can still choose to be asked.`
                    : `${devLabel} in programs only. ${DIAL_MEANS[effective.dial]}`;
                }
                return DIAL_MEANS[effective.dial];
              })();

              return (
                <div key={kind} className="flex flex-wrap items-center justify-between gap-x-4">
                  <div className="min-w-0 flex-1">
                    <PolicyDialRow
                      label={labels[kind]}
                      value={overridden ? null : configured}
                      inherited={scope === "everyone" ? undefined : { dial: everyone.dial, from: "Everyone" }}
                      locked={scope === "everyone" ? everyone.locked : undefined}
                      onLockedChange={scope === "everyone" ? (locked) => setEveryoneLock(kind, locked) : undefined}
                      state={rowState}
                      lockedBy={overridden ? "Everyone" : undefined}
                      onChange={(dial) => changeDial(kind, dial)}
                      testId={`team-override-${kind}`}
                    />
                  </div>
                  {overridden ? (
                    <DenButton variant="ghost" size="xs" className="mb-2 shrink-0 text-[var(--dls-text-secondary)]"
                      onClick={() => changeDial(kind, null)}>
                      Clear overridden rule
                    </DenButton>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="flex flex-col gap-3 border-t border-[var(--dls-border)] pt-4">
            {conflictItems.length > 0 ? (
              <p role="status" className="flex items-start gap-2 text-[13px] text-[var(--dls-text-secondary)]">
                <Lock className="mt-1 size-3.5 shrink-0" strokeWidth={1.5} aria-hidden />
                <span>
                  {conflictItems.length} {conflictItems.length === 1 ? "team rule no longer applies" : "team rules no longer apply"}:{" "}
                  {conflictItems.join(", ")} {conflictItems.length === 1 ? "is" : "are"} overridden by Everyone’s lock.
                </span>
              </p>
            ) : null}
            <p className="text-[13px] text-[var(--dls-text-secondary)]" aria-live="polite">
              {priya.by.layer === "org"
                ? `Priya is in ${MEMBER_TEAMS.priya}: Everyone’s locked rule applies for dev keys in programs.`
                : bothPriyaTeamsSet
                  ? `Priya is in ${MEMBER_TEAMS.priya}: ${priya.by.name} is stricter, so it applies for dev keys in programs.`
                  : `Priya is in ${MEMBER_TEAMS.priya}: ${priya.by.name} applies for dev keys in programs.`}
            </p>
            <div className="min-w-0 @min-[960px]:[&>section>div.grid]:grid-cols-[minmax(0,1.38fr)_minmax(0,1.3fr)_minmax(0,1.07fr)]!">
              <TryRequest key={replay} policy={policy} defaultMember="priya" />
            </div>
          </div>
        </DenFrame>
      </Stage>
      <Notes items={[
        "Rules flow from Everyone to teams, then to the member and the chat.",
        "Teams can tighten rules or loosen trusted routes wherever Everyone leaves a rule unlocked.",
        "When a member belongs to two teams, the stricter rule wins; locking at Everyone stops looser team rules.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-team-override",
  group: "Rules",
  title: "A team changes Everyone's rule",
  summary: "A team can be stricter, or looser where Everyone allows it.",
  built: true,
  Component: TeamOverride,
});
