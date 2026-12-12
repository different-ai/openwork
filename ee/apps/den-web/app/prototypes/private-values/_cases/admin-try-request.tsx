"use client";

import { Lock } from "lucide-react";
import { useId, useState } from "react";

import { DenSelect } from "../../../(den)/_components/ui/select";
import { DenSwitch } from "../../../(den)/_components/ui/switch";
import { DenTable, type DenTableColumn } from "../../../(den)/_components/ui/table";
import { MEMBER_TEAMS, MemberTabs, Notes, PolicyTabs, Stage, type MemberName } from "../_kit/case-layout";
import { LayerTrace } from "../_kit/try-request";
import { defineCase } from "../case";
import {
  CHAT, MEMBERS, PLACES, POLICIES, SECRETS, placeAction, placeName, resolve, sourceLabel,
  type Outcome, type PolicyName, type TraceStep,
} from "../model";

type SecretKey = keyof typeof SECRETS;
type PlaceKey = keyof typeof PLACES;

const secretKeys: SecretKey[] = ["freestyle", "daytona", "stripeLive", "github", "payroll", "gemini", "accessToken"];
const placeKeys: PlaceKey[] = ["summarize", "listVms", "stopIdle", "deploy", "freestyleApi", "unknownApi", "stripeApi", "payrollPage"];
const memberKeys: MemberName[] = ["maya", "omar", "priya", "sam"];
const presets = [
  ["freestyle", "summarize"],
  ["freestyle", "freestyleApi"],
  ["freestyle", "unknownApi"],
  ["payroll", "payrollPage"],
  ["stripeLive", "stripeApi"],
  ["gemini", "summarize"],
] as const satisfies ReadonlyArray<readonly [SecretKey, PlaceKey]>;
const results: Record<Outcome["result"], string> = { auto: "Runs without asking", ask: "Asks", blocked: "Blocked" };
const secondaryInk = "text-[var(--dls-text-secondary)]";

function personalize(text: string, firstName: string) {
  return text
    .replaceAll("asks you", `asks ${firstName}`)
    .replaceAll("by you", `by ${firstName}`)
    .replace(/^You chose/, `${firstName} chose`)
    .replace(/^You always allow/, `${firstName} always allows`)
    .replace(/^You allowed/, `${firstName} allowed`)
    .replace(/^Your choice/, `${firstName}’s choice`);
}

function outcomeLabel(outcome: Outcome, firstName: string) {
  if (outcome.waiting) return `Waits for ${firstName}`;
  if (outcome.result === "ask") return `Asks ${firstName}`;
  return results[outcome.result];
}

function Status({ outcome, firstName }: { outcome: Outcome; firstName: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {outcome.result === "blocked" ? <Lock className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden /> : null}
      {outcomeLabel(outcome, firstName)}
    </span>
  );
}

function decidingName(outcome: Outcome, member: MemberName) {
  return outcome.by.layer === "member" ? MEMBERS[member].name : outcome.by.name;
}

function fullTrace(outcome: Outcome, policy: PolicyName, member: MemberName): TraceStep[] {
  const firstName = MEMBERS[member].name.split(" ")[0];
  const emptySteps: TraceStep[] = [
    { layer: { layer: "org", name: `Everyone at ${POLICIES[policy].name}` }, effect: "passes", text: "No rule applies." },
    { layer: { layer: "team", name: MEMBER_TEAMS[member] }, effect: "passes", text: "No team override applies." },
    { layer: { layer: "member", name: MEMBERS[member].name }, effect: "passes", text: "Nothing to decide." },
    { layer: { layer: "chat", name: "This chat" }, effect: "passes", text: "Nothing to decide." },
  ];
  return emptySteps.map((fallback) => {
    const step = outcome.trace.find(({ layer }) => layer.layer === fallback.layer.layer);
    if (!step) return fallback;
    return {
      ...step,
      layer: step.layer.layer === "member" ? fallback.layer : step.layer,
      text: personalize(step.text, firstName),
    };
  });
}

function placeLabel(key: PlaceKey) {
  const place = PLACES[key];
  const name = placeName(place);
  if (place.kind === "program") return `Run ${name}`;
  if (place.kind === "request") return `Send to ${name}`;
  return `Fill the ${place.field} on ${name}`;
}

type PresetRow = {
  key: string;
  secretKey: SecretKey;
  placeKey: PlaceKey;
  outcome: Outcome;
  decides: string;
  firstName: string;
};

function AdminTryRequest() {
  const id = useId();
  const [policyKey, setPolicy] = useState<PolicyName>("trusting");
  const [memberKey, setMember] = useState<MemberName>("maya");
  const [secretKey, setSecret] = useState<SecretKey>("freestyle");
  const [placeKey, setPlace] = useState<PlaceKey>("summarize");
  const [unattended, setUnattended] = useState(false);
  const policy = POLICIES[policyKey];
  const member = MEMBERS[memberKey];
  const firstName = member.name.split(" ")[0];
  function check(secret: SecretKey, place: PlaceKey) {
    return resolve({ policy, member, chat: CHAT, use: { secrets: [SECRETS[secret]], place: PLACES[place], unattended } });
  }
  const outcome = check(secretKey, placeKey);
  const rows = presets.map(([sKey, pKey]): PresetRow => {
    const rowOutcome = check(sKey, pKey);
    return { key: `${sKey}-${pKey}`, secretKey: sKey, placeKey: pKey, outcome: rowOutcome, decides: decidingName(rowOutcome, memberKey), firstName };
  });

  const columns: DenTableColumn<PresetRow>[] = [
    {
      key: "request", header: "Request", width: "50%",
      render: ({ secretKey: sKey, placeKey: pKey }) => {
        const secret = SECRETS[sKey];
        const isSelected = sKey === secretKey && pKey === placeKey;
        const name = sKey === "gemini" ? "the pasted key" : secret.name;
        const isMono = sKey !== "gemini" && name.includes("_");
        return (
          <button
            type="button"
            aria-pressed={isSelected}
            onClick={() => { setSecret(sKey); setPlace(pKey); }}
            className="static cursor-pointer text-left [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[var(--dls-accent)]"
          >
            Use <span className={isMono ? "whitespace-nowrap font-mono text-[12px] font-medium" : secret.source.kind === "paste" ? undefined : "font-medium"}>
              {name}
            </span> to {placeAction(PLACES[pKey])}
          </button>
        );
      },
    },
    {
      key: "outcome", header: "Outcome", width: "27%",
      render: ({ outcome: rowOutcome, firstName: name }) => (
        <span className={rowOutcome.result === "blocked" ? secondaryInk : "font-medium"}>
          <Status outcome={rowOutcome} firstName={name} />
        </span>
      ),
    },
    {
      key: "decides", header: "Decided by", width: "23%",
      render: ({ decides }) => <span className={`whitespace-nowrap ${secondaryInk}`}>{decides}</span>,
    },
  ];

  const detailSummary = outcome.waiting
    ? "Pauses until answered."
    : outcome.result === "blocked"
      ? `Set by ${decidingName(outcome, memberKey)}.`
      : personalize(outcome.summary, firstName);

  return (
    <div className="flex min-w-0 flex-col gap-6 text-[var(--dls-text-primary)]">
      <div className="flex flex-col gap-2">
        <PolicyTabs value={policyKey} onChange={setPolicy} />
        <MemberTabs value={memberKey} onChange={setMember} />
      </div>
      <div className="grid min-w-0 items-start gap-6 min-[1120px]:grid-cols-[minmax(0,0.92fr)_minmax(0,1.25fr)]">
        <Stage label="Single request" hint={unattended ? "Nobody at the desk" : undefined}>
          <div className="grid min-w-0 gap-3 pt-2">
            <div className="min-w-0">
              <label htmlFor={`${id}-member`} className={`mb-1 block text-xs ${secondaryInk}`}>Member</label>
              <DenSelect id={`${id}-member`} size="sm" value={memberKey} onChange={(e) => { const next = memberKeys.find((k) => k === e.target.value); if (next) setMember(next); }}>
                {memberKeys.map((key) => <option key={key} value={key}>{MEMBERS[key].name}</option>)}
              </DenSelect>
            </div>
            <div className="min-w-0">
              <label htmlFor={`${id}-secret`} className={`mb-1 block text-xs ${secondaryInk}`}>Secret</label>
              <DenSelect id={`${id}-secret`} size="sm" value={secretKey} onChange={(e) => { const next = secretKeys.find((k) => k === e.target.value); if (next) setSecret(next); }}>
                {secretKeys.map((key) => <option key={key} value={key}>{SECRETS[key].name} ({sourceLabel(SECRETS[key])})</option>)}
              </DenSelect>
            </div>
            <div className="min-w-0">
              <label htmlFor={`${id}-place`} className={`mb-1 block text-xs ${secondaryInk}`}>Place</label>
              <DenSelect id={`${id}-place`} size="sm" value={placeKey} onChange={(e) => { const next = placeKeys.find((k) => k === e.target.value); if (next) setPlace(next); }}>
                {placeKeys.map((key) => <option key={key} value={key}>{placeLabel(key)}</option>)}
              </DenSelect>
            </div>
            <label className={`flex w-fit items-center gap-2 text-xs ${secondaryInk}`}>
              <DenSwitch size="sm" aria-label="Nobody at the desk" checked={unattended} onChange={setUnattended} />
              Nobody at the desk
            </label>
          </div>
          <div className="mt-2 space-y-3 border-t border-[var(--dls-border)] pt-3">
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm" aria-live="polite" aria-atomic="true">
              <span className="font-semibold">
                <Status outcome={outcome} firstName={firstName} />
              </span>
              <span className={`text-xs ${secondaryInk}`}>
                {detailSummary}
              </span>
            </p>
            {outcome.result === "ask" && !outcome.waiting ? (
              <div className={`space-y-1 text-xs ${secondaryInk}`}>
                <div className="font-medium text-[var(--dls-text-primary)]">Approval choices</div>
                <ul className="space-y-1">
                  {outcome.offers.map((offer) => (
                    <li key={offer.scope} className="flex items-baseline gap-1.5">
                      {!offer.available ? <Lock className="relative top-0.5 size-3 shrink-0" strokeWidth={1.5} aria-hidden /> : null}
                      <span>
                        {offer.label}{offer.lockedReason ? ` — ${personalize(offer.lockedReason, firstName)}` : null}
                        {outcome.suggested === offer.scope ? ` (default for ${firstName})` : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <LayerTrace trace={fullTrace(outcome, policyKey, memberKey)} />
          </div>
        </Stage>
        <Stage label="Preset requests" hint={unattended ? `${member.name} (nobody at the desk)` : member.name}>
          <div className="[&_table]:min-w-[540px]">
            <DenTable
              density="compact"
              cellAlign="middle"
              columns={columns}
              rows={rows}
              getRowKey={(row) => row.key}
              rowClassName="relative hover:bg-[var(--dls-hover)] has-[[aria-pressed=true]]:bg-[var(--dls-hover)]"
            />
          </div>
        </Stage>
      </div>
      <Notes items={[
        "An admin can test a rule before saving it.",
        "The trace follows the same decisions the member sees.",
        "When nobody is at the desk, any request that needs approval waits instead of asking.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-try-request",
  group: "Check",
  title: "Try a request",
  summary: "Pick a member and a request, and see what happens and which layer decided.",
  built: true,
  Component: AdminTryRequest,
});
