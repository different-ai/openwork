"use client";

import { useId, useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenInput } from "../../../(den)/_components/ui/input";
import { defineCase } from "../case";
import { Notes, Stage } from "../_kit/case-layout";
import { DenFrame } from "../_kit/den-frame";
import { RouteRuleList } from "../_kit/route-rules";
import { TryRequest } from "../_kit/try-request";
import {
  MEMBERS, PLACES, POLICIES, SECRETS, TEAMS, orgBound, placeMatches, secretMatches,
  type OrgPolicy, type Rule,
} from "../model";

const trusting = POLICIES.trusting;
const engineering = trusting.teams.find(({ id }) => id === TEAMS.engineering) ?? { id: TEAMS.engineering, name: "Engineering", rules: [] };
const inherited = trusting.everyone.filter(({ locked }) => locked)
  .map((rule) => ({ rule, from: `Everyone at ${trusting.name}` }));
const stores = Array.from(new Set(Object.values(SECRETS).flatMap(({ source }) => source.kind === "command" ? [source.store] : [])));
const suggestions = [
  {
    pattern: `${SECRETS.freestyle.source.command.slice(0, 3).join(" ")} * --env dev *`,
    label: `Dev keys from ${SECRETS.freestyle.source.store}`,
  },
  {
    pattern: `${SECRETS.stripeLive.source.command.join(" ").split("/Stripe/")[0]}/*`,
    label: `Finance vault in ${SECRETS.stripeLive.source.store}`,
  },
  ...stores.map((store) => ({ pattern: `store:${store}`, label: `Anything from ${store}` })),
];
const secondaryInk = "text-[var(--dls-text-secondary)]";

const fixtures = Object.entries(SECRETS).flatMap(([secret, value]) => Object.entries(PLACES).map(([place, destination]) => ({
  secret, place, use: { secrets: [value], place: destination },
})));

function policyWithRules(rules: Rule[]): OrgPolicy {
  return { ...trusting, teams: trusting.teams.map((team) => team.id === engineering.id ? { ...team, rules } : team) };
}

function requestForRoute(rule: Rule, previous: Rule[], next: Rule[]) {
  const before = policyWithRules(previous);
  const after = policyWithRules(next);
  const matches = fixtures.filter(({ use }) => secretMatches(rule.secret, use.secrets[0]) && placeMatches(rule.place, use.place));
  return matches.find(({ use }) => {
    const nextBound = orgBound(after, MEMBERS.maya, use);
    return nextBound.rule?.id === rule.id && nextBound.dial !== orgBound(before, MEMBERS.maya, use).dial;
  }) ?? matches[0];
}

function sameRules(left: Rule[], right: Rule[]) {
  return left.length === right.length && left.every((rule, index) => {
    const other = right[index];
    return rule.id === other.id && rule.secret === other.secret && rule.place === other.place &&
      rule.dial === other.dial && rule.locked === other.locked && rule.note === other.note;
  });
}

function countRuleChanges(draft: Rule[], saved: Rule[]) {
  const savedById = new Map(saved.map((rule, index) => [rule.id, { rule, index }]));
  const draftById = new Map(draft.map((rule, index) => [rule.id, { rule, index }]));
  let count = 0;
  for (const [id, { rule, index }] of draftById) {
    const prior = savedById.get(id);
    if (!prior || prior.rule.dial !== rule.dial || prior.rule.secret !== rule.secret || prior.rule.place !== rule.place || prior.index !== index) count += 1;
  }
  for (const id of savedById.keys()) {
    if (!draftById.has(id)) count += 1;
  }
  return count;
}

function ConfirmBroadRoute({ onAdd, onCancel }: { onAdd: () => void; onCancel: () => void }) {
  const id = useId();
  const [teamName, setTeamName] = useState("");
  const confirmed = teamName.trim() === engineering.name;

  return (
    <form className="mt-2 space-y-2 border-y border-[var(--dls-border)] py-3" onSubmit={(event) => {
      event.preventDefault();
      if (confirmed) onAdd();
    }} onKeyDown={(event) => {
      if (event.key === "Escape") onCancel();
    }}>
      <label htmlFor={id} className={`block text-[13px] ${secondaryInk}`}>
        Type {engineering.name} to let any secret run in any place without asking, wherever Everyone isn’t locked.
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <DenInput id={id} autoFocus value={teamName} placeholder={engineering.name} autoComplete="off" spellCheck={false} className="h-8! max-w-56 px-3! text-[13px]!" onChange={(event) => setTeamName(event.target.value)} />
        <DenButton type="submit" size="sm" disabled={!confirmed}>Allow all routes</DenButton>
        <DenButton variant="ghost" size="sm" onClick={onCancel}>Cancel</DenButton>
      </div>
    </form>
  );
}

function TrustedRoutes() {
  const [rules, setRules] = useState(engineering.rules);
  const [saved, setSaved] = useState(engineering.rules);
  const [undo, setUndo] = useState<Rule[] | null>(null);
  const [broadRoute, setBroadRoute] = useState<Rule | null>(null);
  const [replay, setReplay] = useState(0);
  const [preview, setPreview] = useState<{ turn: number; routeId: string; match: ReturnType<typeof requestForRoute> } | null>(null);
  const dirty = !sameRules(rules, saved);
  const changeCount = countRuleChanges(rules, saved);
  const hasBroadRoute = rules.some(({ secret, place, dial }) => secret === "*" && place === "*" && dial === "pre_approved");
  const unmatched = preview && !preview.match && rules.some(({ id }) => id === preview.routeId);

  function changeRules(next: Rule[]) {
    const focused = next.find((rule) => {
      const prior = rules.find((existing) => existing.id === rule.id);
      return !prior || prior.dial !== rule.dial;
    });
    if (focused) setPreview({ turn: (preview?.turn ?? 0) + 1, routeId: focused.id, match: requestForRoute(focused, rules, next) });
    setRules(next);
  }

  function requestChange(next: Rule[]) {
    const broad = next.find((rule) => /^\*{2,}$/.test(rule.secret) && rule.place === "*" && rule.dial === "pre_approved" &&
      !rules.some((existing) => existing.id === rule.id && existing.dial === rule.dial));
    if (broad) setBroadRoute({ ...broad, secret: "*" });
    else changeRules(next);
  }

  function replayCase() {
    setRules(engineering.rules);
    setSaved(engineering.rules);
    setUndo(null);
    setBroadRoute(null);
    setPreview(null);
    setReplay(replay + 1);
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Stage label="Proposed" hint={<DenButton variant="ghost" size="xs" onClick={replayCase}>Replay case</DenButton>}>
        <DenFrame scope={{ team: engineering.name }} dirty={dirty}
          dirtyLabel={`${changeCount} ${changeCount === 1 ? "change" : "changes"}`}
          saved={undo ? "Saved just now" : undefined}
          onSave={() => { setUndo(saved); setSaved(rules); }}
          onDiscard={() => { setRules(saved); setBroadRoute(null); }}
          onUndo={() => { if (undo) { setRules(undo); setSaved(undo); setUndo(null); setBroadRoute(null); } }}>
          <div className="flex min-w-0 flex-col gap-6">
            <section aria-label="Trusted routes" className="min-w-0">
              <RouteRuleList key={replay} scopeName={engineering.name} rules={rules} inherited={inherited} suggestions={suggestions} onChange={requestChange} />
              {broadRoute ? <ConfirmBroadRoute key={broadRoute.id} onCancel={() => setBroadRoute(null)} onAdd={() => {
                changeRules(rules.some(({ id }) => id === broadRoute.id)
                  ? rules.map((rule) => rule.id === broadRoute.id ? broadRoute : rule)
                  : [...rules, broadRoute]);
                setBroadRoute(null);
              }} /> : !hasBroadRoute ? (
                <DenButton className={`mt-1 px-0! ${secondaryInk}`} variant="ghost" size="xs" onClick={() => setBroadRoute({ id: `route-${crypto.randomUUID()}`, secret: "*", place: "*", dial: "pre_approved" })}>Allow all routes for {engineering.name}…</DenButton>
              ) : null}
            </section>
            <div className="min-w-0 space-y-2">
              <p className={`text-[13px] ${secondaryInk}`}>Members affected: <strong className="font-medium text-[var(--dls-text-primary)]">14 in {engineering.name}</strong></p>
              {unmatched ? <p role="status" className={`text-[12px] ${secondaryInk}`}>No sample request matches this route.</p> : null}
              <TryRequest key={`${replay}-${preview?.turn ?? 0}`} policy={policyWithRules(rules)} defaultSecret={preview?.match?.secret} defaultPlace={preview?.match?.place} />
            </div>
          </div>
        </DenFrame>
      </Stage>
      <Notes items={[
        "Loosening a trusted route is as explicit as blocking a risky one: every route names a source and a place.",
        "Allowing every secret everywhere requires typing the team name so nobody opens a blank check by accident.",
        "Everyone’s locked production rule still asks before every use, even when Engineering allows other routes without asking.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-trusted-routes",
  group: "Rules",
  title: "Trusted routes",
  summary: "An admin allows a source and a place in advance, so members are not asked.",
  built: true,
  Component: TrustedRoutes,
});
