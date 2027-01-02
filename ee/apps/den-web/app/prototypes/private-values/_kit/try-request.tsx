"use client";

import { Lock } from "lucide-react";
import { useId, useState } from "react";

import { AUTOMATION_CARD_CLASS } from "../../../(den)/_components/ui/dashboard-styles";
import { DenSelect } from "../../../(den)/_components/ui/select";
import { DenSwitch } from "../../../(den)/_components/ui/switch";
import { CHAT, MEMBERS, PLACES, POLICIES, SECRETS, placeAction, resolve, sourceLabel, type Outcome, type PolicyName } from "../model";
import { MEMBER_TEAMS, PolicyTabs, Stage, type MemberName } from "./case-layout";
import type { LayerTraceProps, TryRequestProps } from "./contracts";

const memberKeys: MemberName[] = ["maya", "omar", "priya", "sam"];
const secretKeys: Array<keyof typeof SECRETS> = ["freestyle", "daytona", "stripeLive", "github", "payroll", "gemini", "accessToken"];
const placeKeys: Array<keyof typeof PLACES> = ["summarize", "listVms", "stopIdle", "deploy", "freestyleApi", "unknownApi", "stripeApi", "payrollPage"];

const secondaryInk = "text-[var(--dls-text-secondary)]";
const primaryInk = "text-[var(--dls-text-primary)]";

function outcomeCopy(outcome: Outcome, firstName: string): { lead: string; detail: string } {
  if (outcome.result === "auto") {
    return { lead: "Runs without asking.", detail: outcome.summary };
  }
  if (outcome.result === "blocked") {
    const detail = outcome.summary.startsWith("Blocked by ")
      ? `Set by ${outcome.summary.slice("Blocked by ".length)}`
      : outcome.summary;
    return { lead: "Blocked.", detail };
  }
  if (outcome.waiting) {
    return { lead: `Waits for ${firstName}.`, detail: "The run pauses until they answer." };
  }
  return { lead: `Asks ${firstName}.`, detail: outcome.summary };
}

export function TryRequest({
  policy,
  defaultMember = "maya",
  defaultSecret = "freestyle",
  defaultPlace = "summarize",
  unattended = false,
  compact = false,
}: TryRequestProps) {
  const id = useId();
  const [pickedMember, setMember] = useState(defaultMember);
  const [pickedSecret, setSecret] = useState(defaultSecret);
  const [pickedPlace, setPlace] = useState(defaultPlace);
  const [nobodyAtDesk, setNobodyAtDesk] = useState(unattended);
  const memberKey = compact ? defaultMember : pickedMember;
  const secretKey = secretKeys.find((key) => key === (compact ? defaultSecret : pickedSecret)) ?? "freestyle";
  const placeKey = placeKeys.find((key) => key === (compact ? defaultPlace : pickedPlace)) ?? "summarize";
  const member = MEMBERS[memberKey];
  const secret = SECRETS[secretKey];
  const place = PLACES[placeKey];
  const firstName = member.name.split(" ")[0];
  const outcome = resolve({ policy, member, chat: CHAT, use: { secrets: [secret], place, unattended: compact ? unattended : nobodyAtDesk } });
  const copy = outcomeCopy(outcome, firstName);
  const result = (
    <p className={compact ? `text-[12px] leading-5 ${secondaryInk}` : `text-[13px] leading-5 ${primaryInk}`} aria-live="polite" aria-atomic="true">
      {compact ? (
        <span>
          <span className={`font-medium ${primaryInk}`}>{firstName}</span>, <span className="font-mono">{secret.name}</span> to {placeAction(place)}:{" "}
        </span>
      ) : null}
      <span className={`font-semibold ${primaryInk}`}>
        {outcome.result === "blocked" ? <Lock className="mr-1 inline-block size-3.5 align-[-2px]" strokeWidth={1.6} aria-hidden="true" /> : null}
        {copy.lead}
      </span>{" "}
      <span className={secondaryInk}>{copy.detail}</span>
    </p>
  );

  if (compact) return <div data-testid="prototype-try-request" data-result={outcome.result}>{result}</div>;

  return (
    <section aria-labelledby={`${id}-title`} className={`${AUTOMATION_CARD_CLASS} flex min-w-0 flex-col gap-3.5 px-4 py-3.5`} data-testid="prototype-try-request" data-result={outcome.result}>
      <h3 id={`${id}-title`} className={`text-[13px] font-semibold leading-5 ${primaryInk}`}>Try a request</h3>
      <div className="grid min-w-0 grid-cols-1 gap-2.5 min-[560px]:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_minmax(0,1.25fr)]">
        <div className="min-w-0">
          <label htmlFor={`${id}-member`} className={`mb-1 block text-[12px] ${secondaryInk}`}>Member</label>
          <DenSelect id={`${id}-member`} size="sm" value={memberKey} onChange={(event) => { const next = memberKeys.find((k) => k === event.target.value); if (next) setMember(next); }}>
            {memberKeys.map((key) => <option key={key} value={key}>{MEMBERS[key].name}, {MEMBER_TEAMS[key]}</option>)}
          </DenSelect>
        </div>
        <div className="min-w-0">
          <label htmlFor={`${id}-secret`} className={`mb-1 block text-[12px] ${secondaryInk}`}>Secret</label>
          <DenSelect id={`${id}-secret`} size="sm" value={secretKey} onChange={(event) => setSecret(event.target.value)}>
            {secretKeys.map((key) => (
              <option key={key} value={key}>
                {`${SECRETS[key].name} (${sourceLabel(SECRETS[key])})`}
              </option>
            ))}
          </DenSelect>
        </div>
        <div className="min-w-0">
          <label htmlFor={`${id}-place`} className={`mb-1 block text-[12px] ${secondaryInk}`}>Place</label>
          <DenSelect id={`${id}-place`} size="sm" value={placeKey} onChange={(event) => setPlace(event.target.value)}>
            {placeKeys.map((key) => {
              const action = placeAction(PLACES[key]);
              return <option key={key} value={key}>{action.charAt(0).toUpperCase()}{action.slice(1)}</option>;
            })}
          </DenSelect>
        </div>
      </div>
      <label className={`flex w-fit cursor-pointer items-center gap-2 text-[12px] ${secondaryInk}`}>
        <DenSwitch size="sm" aria-label="Nobody at the desk" checked={nobodyAtDesk} onChange={setNobodyAtDesk} />
        Nobody at the desk
      </label>
      <div className="border-t border-[var(--dls-border)] pt-3">
        {result}
        {outcome.result === "ask" ? (
          <div className={`mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[12px] leading-5 ${secondaryInk}`}>
            <span className="shrink-0">Approval choices:</span>
            <ul className="contents" role="list">
              {outcome.offers.map((offer) => {
                const isDefault = outcome.suggested === offer.scope;
                return (
                  <li
                    key={offer.scope}
                    className={`inline-flex items-baseline gap-1 ${offer.available ? primaryInk : secondaryInk}`}
                  >
                    {!offer.available ? <Lock className="relative top-0.5 size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" /> : null}
                    <span className={isDefault && offer.available ? "font-medium" : undefined}>
                      {offer.label}
                    </span>
                    {offer.lockedReason ? <span className={secondaryInk}>({offer.lockedReason})</span> : null}
                    {isDefault && offer.available ? <span className={secondaryInk}>(default for {firstName})</span> : null}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </div>
      <LayerTrace trace={outcome.trace} />
    </section>
  );
}

export function LayerTrace({ trace }: LayerTraceProps) {
  return (
    <ol aria-label="Permission layers" className="relative flex flex-col" data-testid="prototype-layer-trace">
      {trace.map((step, index) => {
        const isLast = index === trace.length - 1;
        const locked = step.effect === "bounds" || step.effect === "blocks";
        return (
          <li
            key={`${step.layer.layer}-${step.layer.name}`}
            className={`relative flex items-start justify-between gap-3 pl-5 ${isLast ? "pt-1.5" : "py-1.5"}`}
          >
            {!isLast ? (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-[4.5px] top-[18px] bottom-[-6px] w-px bg-[var(--dls-border)]"
              />
            ) : null}
            <span
              aria-hidden="true"
              className={
                step.decisive
                  ? "pointer-events-none absolute left-0 top-[11px] size-2.5 rounded-full bg-[var(--dls-text-primary)] ring-2 ring-[var(--dls-surface)]"
                  : "pointer-events-none absolute left-[1px] top-[12px] size-2 rounded-full border border-[var(--dls-border)] bg-[var(--dls-surface)]"
              }
            />
            <div className={`min-w-0 flex-1 ${step.decisive ? primaryInk : secondaryInk}`}>
              <div className={`flex items-center gap-1.5 text-[13px] leading-5 ${step.decisive ? "font-semibold" : "font-medium"}`}>
                {locked ? <Lock className="size-3 shrink-0" strokeWidth={1.6} aria-hidden="true" /> : null}
                <span>{step.layer.name}</span>
              </div>
              <p className={`text-[12px] leading-[18px] ${step.decisive ? primaryInk : secondaryInk}`}>{step.text}</p>
            </div>
            {step.decisive ? (
              <span className="mt-0.5 shrink-0 rounded-md bg-[var(--dls-hover)] px-1.5 py-0.5 text-[11px] font-medium leading-4 text-[var(--dls-text-primary)]">
                Decides
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

export function Preview() {
  const [policy, setPolicy] = useState<PolicyName>("trusting");

  return (
    <div className="flex max-w-4xl flex-col gap-6">
      <Stage label="Request simulator">
        <PolicyTabs value={policy} onChange={setPolicy} />
        <TryRequest policy={POLICIES[policy]} />
      </Stage>
      <Stage label="Same request, different members">
        <div className="flex flex-col gap-1">
          {memberKeys.map((member) => <TryRequest key={member} policy={POLICIES.trusting} defaultMember={member} compact />)}
        </div>
      </Stage>
      <Stage label="Unattended request">
        <TryRequest policy={POLICIES.balanced} unattended />
      </Stage>
    </div>
  );
}
