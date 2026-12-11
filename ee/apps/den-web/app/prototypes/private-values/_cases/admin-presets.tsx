"use client";

import { Lock } from "lucide-react";
import { useId, useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenOptionCard } from "../../../(den)/_components/ui/option-card";
import { SavedUndoLine } from "../../../(den)/dashboard/_components/scoped-setting";
import { Notes, Stage } from "../_kit/case-layout";
import { DenFrame } from "../_kit/den-frame";
import { PolicyDialRow } from "../_kit/policy-dial";
import { TryRequest } from "../_kit/try-request";
import { defineCase } from "../case";
import {
  CHAT, DIAL_LABEL, DIAL_MEANS, FIRST_USE, MEMBERS, PLACES, POLICIES, POLICY_LABEL, SECRETS, TEAMS,
  orgBound, resolve, type Dial, type OrgPolicy, type Rule, type Use,
} from "../model";

const channels = [
  { key: "programs", label: "Programs", place: "programs", sample: FIRST_USE },
  { key: "requests", label: "Requests", place: "sites", sample: { secrets: [SECRETS.freestyle], place: PLACES.freestyleApi } },
  { key: "websites", label: "Websites in the browser", place: "pages", sample: { secrets: [SECRETS.payroll], place: PLACES.payrollPage } },
] as const satisfies ReadonlyArray<{ key: string; label: string; place: string; sample: Use }>;

type Channel = (typeof channels)[number]["key"];
type DialSetting = { dial: Dial; locked: boolean };
type Rules = { dials: Record<Channel, DialSetting>; routes: Rule[] };
type Posture = "locked" | "balanced" | "trusting";

const member = { ...MEMBERS.maya, teamIds: [] };
const everyoneName = `Everyone at ${POLICIES.open.name}`;

function everyonePolicy(rules: Rules): OrgPolicy {
  return {
    ...POLICIES.open,
    everyone: [
      ...channels.map(({ key, place }) => ({ id: key, secret: "*", place, ...rules.dials[key] })),
      ...rules.routes,
    ],
  };
}

function snapshot(policy: OrgPolicy): Rules {
  function setting(sample: Use): DialSetting {
    const { dial, locked } = orgBound(policy, member, sample);
    return { dial, locked };
  }

  return {
    dials: {
      programs: setting(channels[0].sample),
      requests: setting(channels[1].sample),
      websites: setting(channels[2].sample),
    },
    routes: policy.everyone.filter(({ secret }) => secret !== "*"),
  };
}

const trusting = snapshot(POLICIES.trusting);
const postures: Record<Posture, Rules> = {
  locked: snapshot(POLICIES.locked),
  balanced: snapshot(POLICIES.balanced),
  trusting: {
    ...trusting,
    routes: [
      ...trusting.routes,
      ...(POLICIES.trusting.teams.find(({ id }) => id === TEAMS.engineering)?.rules.filter(({ secret }) => secret !== "*") ?? []),
    ],
  },
};
const postureOrder: Posture[] = ["locked", "balanced", "trusting"];

function experience(posture: Posture) {
  const policy = everyonePolicy(postures[posture]);
  const program = resolve({ policy, member, chat: CHAT, use: FIRST_USE });
  const request = orgBound(policy, member, channels[1].sample);
  const production = orgBound(policy, member, { secrets: [SECRETS.stripeLive], place: PLACES.stripeApi });

  if (program.result === "blocked") {
    return `Programs are blocked; ${DIAL_LABEL[request.dial].toLowerCase()} elsewhere.`;
  }
  if (program.result === "auto") {
    return "Named dev keys run without asking on trusted routes; other uses follow Balanced.";
  }
  const approval = { once: "one use", chat: "one chat", workspace: "this workspace" }[program.ceiling];
  return `Members approve for ${approval}; ${DIAL_LABEL[production.dial].toLowerCase()} for production secrets.`;
}

function routeLabel(rule: Rule) {
  const source = rule.note?.replace(/\.$/, "") ?? "Named source";
  if (rule.place === "programs") return `${source} for programs`;
  if (rule.place.startsWith("site:")) return `${source} on ${rule.place.slice(5)}`;
  return source;
}

function settingText({ dial, locked }: DialSetting) {
  return `${DIAL_LABEL[dial]}${locked ? ", locked" : ""}`;
}

type Change = { id: string; label: string; before?: string; after?: string; locked?: boolean };

function diff(current: Rules, target: Rules): Change[] {
  const changes: Change[] = [];
  for (const { key, label } of channels) {
    const before = current.dials[key];
    const after = target.dials[key];
    if (before.dial !== after.dial || before.locked !== after.locked) {
      changes.push({ id: key, label, before: settingText(before), after: settingText(after), locked: after.locked || after.dial === "blocked" });
    }
  }
  const priorRoutes = new Map(current.routes.map((rule) => [rule.id, rule]));
  const nextRoutes = new Map(target.routes.map((rule) => [rule.id, rule]));
  for (const id of new Set([...nextRoutes.keys(), ...priorRoutes.keys()])) {
    const before = priorRoutes.get(id);
    const after = nextRoutes.get(id);
    const rule = after ?? before;
    if (!rule || (before && after && before.dial === after.dial && before.locked === after.locked)) continue;
    changes.push({
      id,
      label: routeLabel(rule),
      before: before && settingText({ dial: before.dial, locked: !!before.locked }),
      after: after && settingText({ dial: after.dial, locked: !!after.locked }),
      locked: after && (after.locked || after.dial === "blocked"),
    });
  }
  return changes;
}

const quiet = "text-[var(--dls-text-secondary)]";
const divider = "border-[var(--dls-border)]";

function AdminPresets() {
  const radioName = useId();
  const [current, setCurrent] = useState(() => snapshot(POLICIES.open));
  const [selected, setSelected] = useState<Posture | null>("balanced");
  const [previous, setPrevious] = useState<Rules | null>(null);
  const [replay, setReplay] = useState(0);
  const target = selected ? postures[selected] : null;
  const changes = target ? diff(current, target) : [];
  const changeCount = `${changes.length} ${changes.length === 1 ? "change" : "changes"}`;
  const activePosture = postureOrder.find((posture) => diff(current, postures[posture]).length === 0) ?? null;

  function updateDial(key: Channel, change: Partial<DialSetting>) {
    setCurrent((rules) => ({ ...rules, dials: { ...rules.dials, [key]: { ...rules.dials[key], ...change } } }));
    setPrevious(null);
  }

  function replayCase() {
    setCurrent(snapshot(POLICIES.open));
    setSelected("balanced");
    setPrevious(null);
    setReplay((value) => value + 1);
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Stage label="Proposed" hint={<DenButton variant="ghost" size="xs" onClick={replayCase}>Replay case</DenButton>}>
        <DenFrame scope="everyone">
          <div className="flex min-w-0 flex-col gap-6">
            <fieldset className="min-w-0">
              <legend className="mb-2 text-[13px] font-semibold">Choose a posture</legend>
              <div className="grid min-w-0 gap-2 @min-[820px]:grid-cols-3">
                {postureOrder.map((posture) => (
                  <DenOptionCard key={posture} type="radio" name={radioName} title={POLICY_LABEL[posture]}
                    checked={selected !== null ? selected === posture : activePosture === posture}
                    onChange={(checked) => { if (checked) setSelected(posture); }}
                    description={<span className={quiet}>{experience(posture)}</span>} />
                ))}
              </div>
            </fieldset>

            {selected ? (
              <section aria-label="Changes to review" className={`min-w-0 border-y py-3 ${divider}`}>
                <h3 className="text-[13px] font-semibold">{changes.length ? `${changeCount} to review` : "Current rules already match"}</h3>
                {changes.length ? (
                  <ul aria-label="Changes" className="mt-2 flex flex-col gap-1.5 text-[13px] leading-5">
                    {changes.map(({ id, label, before, after, locked }) => (
                      <li key={id} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <span className="font-medium">{label}:</span>
                        <span>
                          {locked ? <Lock className={`mr-1 inline-block size-3 align-[-1px] ${quiet}`} strokeWidth={1.5} aria-hidden /> : null}
                          {after ?? "Remove this route"}
                          <span className={quiet}>{before ? ` — was ${before}` : " — new route"}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <DenButton size="sm" variant="ghost" onClick={() => setSelected(null)}>Keep current rules</DenButton>
                  {target && changes.length ? (
                    <DenButton size="sm" onClick={() => {
                      setPrevious(current);
                      setCurrent(target);
                      setSelected(null);
                    }}>Apply {changeCount}</DenButton>
                  ) : null}
                </div>
              </section>
            ) : previous ? (
              <SavedUndoLine message="Applied just now" onUndo={() => { setCurrent(previous); setPrevious(null); }} />
            ) : null}

            <section aria-label="Current rules" className="min-w-0">
              <h3 className="text-[13px] font-semibold">Current rules</h3>
              <div className="divide-y divide-[var(--dls-border)]">
                {channels.map(({ key, label }) => {
                  const { dial, locked } = current.dials[key];
                  const state = locked || dial === "blocked" ? (
                    <>
                      <Lock className="mr-1 inline-block size-3 align-[-1px]" strokeWidth={1.5} aria-hidden />
                      {dial === "blocked" ? `Blocked by ${everyoneName}.` : `Locked by ${everyoneName}. ${dial === "pre_approved" ? "Runs without asking." : DIAL_MEANS[dial]}`}
                    </>
                  ) : DIAL_MEANS[dial];
                  return <PolicyDialRow key={key} label={label} value={dial} locked={locked} state={state}
                    onChange={(value) => { if (value !== null && value !== dial) updateDial(key, { dial: value }); }}
                    onLockedChange={(value) => updateDial(key, { locked: value })} />;
                })}
              </div>
              {current.routes.length ? (
                <div className={`border-t pt-3 ${divider}`}>
                  <h4 className="text-[13px] font-semibold">Routes</h4>
                  <ul className="mt-1 divide-y divide-[var(--dls-border)] text-[13px]">
                    {current.routes.map((rule) => (
                      <li key={rule.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
                        <span>{routeLabel(rule)}</span>
                        <span className={quiet}>
                          {rule.locked ? <Lock className="mr-1 inline-block size-3 align-[-1px]" strokeWidth={1.5} aria-hidden /> : null}
                          {settingText({ dial: rule.dial, locked: !!rule.locked })}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
            <TryRequest key={replay} policy={everyonePolicy(current)} />
          </div>
        </DenFrame>
      </Stage>
      <Notes items={[
        "Start from a clear posture — Locked down, Balanced, or Trusted sources — then fine-tune individual rules.",
        "Every change is previewed as a plain-English diff before anything is applied.",
        "Undo restores the earlier rules, including locks and trusted routes.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-presets",
  group: "Rules",
  title: "Start from a posture",
  summary: "Three starting points an admin can apply and then adjust.",
  built: true,
  Component: AdminPresets,
});
