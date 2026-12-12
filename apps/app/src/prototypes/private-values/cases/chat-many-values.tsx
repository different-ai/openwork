import { Check } from "lucide-react";
import { useState, type KeyboardEvent, type MouseEvent } from "react";

import { SecretField } from "@/components/secret-field";
import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Notes, PolicyTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import {
  CHAT, MEMBERS, OFFER_SCOPES, PLACES, POLICIES, SECRETS, grantFor, resolve, sourceLabel,
  type OfferScope, type PolicyName, type Use,
} from "../model";

const deploy: Use = { secrets: [SECRETS.freestyle, SECRETS.daytona, SECRETS.github, SECRETS.gemini], place: PLACES.deploy };
const displayPlace = { ...PLACES.deploy, command: PLACES.deploy.command.slice(0, 1) };
const you = { layer: "member", name: "You" } as const;
const frameHeight = 844;
const frameClass = "[&>[role=region]]:flex-col [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:flex-wrap [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:max-w-full [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:whitespace-normal [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:wrap-anywhere";
type Answer = OfferScope | "deny";

function DeployTurn() {
  return <UserTurn>Deploy the latest changes to staging.</UserTurn>;
}

function TodayRun() {
  const [answer, setAnswer] = useState<"once" | "deny" | null>(null);

  function onClick(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button[data-testid]");
    if (!button || button.disabled) return;
    const id = button.dataset.testid;
    if (id !== "session-computer-credential-allow" && id !== "session-computer-credential-dismiss") return;
    event.preventDefault();
    event.stopPropagation();
    setAnswer(id === "session-computer-credential-allow" ? "once" : "deny");
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.dataset.testid !== "session-computer-credential-paste") return;
    const run = event.currentTarget.querySelector<HTMLButtonElement>('button[data-testid="session-computer-credential-allow"]');
    if (run && !run.disabled) {
      event.preventDefault();
      event.stopPropagation();
      setAnswer("once");
    }
  }

  return (
    <ChatFrame className={frameClass} height={frameHeight} dock={answer === null ? (
      <div className="[&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent [&_[data-credential=values]_ul]:max-h-105" onClickCapture={onClick} onKeyDownCapture={onKeyDown}>
        <TodayCard request={TODAY.manyValues} />
      </div>
    ) : undefined}>
      <DeployTurn />
      <div role="status">
        <AgentTurn>{answer === "deny" ? "Staging deployment did not run." : answer === "once" ? "Deployed to staging." : "The staging deployment needs four private values."}</AgentTurn>
      </div>
    </ChatFrame>
  );
}

function ProposedRun({ policyName }: { policyName: PolicyName }) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [again, setAgain] = useState(false);
  const [secondAnswer, setSecondAnswer] = useState<Answer | null>(null);
  const [hasPaste, setHasPaste] = useState(false);
  const policy = POLICIES[policyName];
  const individual = deploy.secrets.map((secret) => ({
    secret,
    outcome: resolve({ policy, member: MEMBERS.maya, chat: CHAT, use: { ...deploy, secrets: [secret] } }),
  }));
  const pending = individual.filter(({ outcome }) => outcome.result === "ask");
  const settled = individual.filter(({ outcome }) => outcome.result === "auto");
  const blocked = individual.filter(({ outcome }) => outcome.result === "blocked");
  const request = { ...deploy, secrets: pending.map(({ secret }) => secret) };
  const tightest = pending.reduce<(typeof pending)[number] | undefined>((previous, entry) => (
    !previous || OFFER_SCOPES.indexOf(entry.outcome.ceiling) < OFFER_SCOPES.indexOf(previous.outcome.ceiling) ? entry : previous
  ), undefined)?.outcome;
  const bundle = pending.length > 0 ? resolve({ policy, member: MEMBERS.maya, chat: CHAT, use: request }) : undefined;
  const needsPaste = pending.some(({ secret }) => secret.source.kind === "paste");
  const outcome = bundle && tightest ? {
    ...tightest,
    offers: bundle.offers.map((offer, index) => {
      const base = { ...tightest.offers[index], label: offer.label, covers: offer.covers };
      if (needsPaste && base.scope === "workspace" && base.available) {
        return { ...base, available: false, lockedReason: "Pasted values stay in memory for this chat." };
      }
      return base;
    }),
  } : undefined;
  const canRun = blocked.length === 0 && (!needsPaste || hasPaste);
  const chat = { ...CHAT, grants: answer === "chat" ? grantFor(request, "chat", CHAT) : CHAT.grants };
  const member = { ...MEMBERS.maya, grants: answer === "workspace" ? grantFor(request, "workspace", CHAT) : MEMBERS.maya.grants };
  const followUp = deploy.secrets.map((secret) => ({
    secret,
    outcome: resolve({ policy, member, chat, use: { ...deploy, secrets: [secret] } }),
  }));
  const followUpAuto = followUp.every(({ outcome: next }) => next.result === "auto");
  const approved = answer !== null && answer !== "deny" && pending.every(({ secret }) => answer === "once" || (
    resolve({ policy, member, chat, use: { ...request, secrets: [secret] } }).result === "auto"
  ));
  const awaitingFirst = answer === null && outcome && blocked.length === 0;
  const awaitingSecond = again && !followUpAuto && secondAnswer === null && outcome && blocked.length === 0;

  function respond(next: Answer) {
    if (next === "deny" || (canRun && outcome?.offers.some(({ scope, available }) => scope === next && available))) {
      (again ? setSecondAnswer : setAnswer)(next);
      setHasPaste(false);
    }
  }

  return (
    <ChatFrame className={frameClass} height={frameHeight} dock={awaitingFirst || awaitingSecond ? (
      <SecretUseCard key={String(again)} use={request} outcome={outcome} ready={canRun} onAnswer={respond} rows={(
        <>
          {settled.length > 0 ? (
            <div className="mt-1 border-t border-dls-border pt-1.5">
              <div className="mb-0.5 text-[11px] font-medium text-muted-foreground">Already allowed</div>
              <ul aria-label="Already allowed" className="divide-y divide-dls-border">
                {settled.map(({ secret, outcome: decision }) => (
                  <li key={secret.id} className="grid grid-cols-1 gap-x-3 py-1 text-muted-foreground @sm:grid-cols-[1.2fr_1fr_1.2fr]">
                    <code className="font-mono">{secret.name}</code>
                    <span>{sourceLabel(secret)}</span>
                    <span className="inline-flex items-center gap-1">
                      <Check aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.75} />
                      <span>{decision.summary.replace(/\.$/, "")}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {needsPaste ? (
            <div className="pt-1.5 pb-0.5">
              <SecretField id="many-values-gemini" label={`Paste ${SECRETS.gemini.name}`} labelHidden placeholder="Paste a demo Gemini key" onValueChange={setHasPaste} onSubmit={() => respond(outcome.suggested)} />
            </div>
          ) : null}
        </>
      )} />
    ) : undefined}>
      <DeployTurn />
      <div role="status" className="flex flex-col gap-0.5">
        {blocked.length > 0 ? (
          <>
            <AgentTurn>Staging deployment did not run.</AgentTurn>
            {blocked.map(({ secret, outcome: decision }) => <UseReceipt key={secret.id} use={{ ...deploy, secrets: [secret] }} state="blocked" by={decision.by} />)}
          </>
        ) : approved ? (
          <>
            <AgentTurn>Deployed to staging.</AgentTurn>
            <UseReceipt use={{ ...request, place: displayPlace }} state="approved" by={you} scope={answer} />
            {settled.map(({ secret, outcome: decision }) => (
              <UseReceipt key={secret.id} use={{ secrets: [secret], place: displayPlace }} state="used" by={decision.by} />
            ))}
            {!again ? (
              <div>
                <Button type="button" size="xs" variant="ghost" className="mt-1 text-muted-foreground" onClick={() => setAgain(true)}>
                  Run deploy again
                </Button>
              </div>
            ) : null}
            {again ? <UserTurn>Run the staging deployment again.</UserTurn> : null}
            {again && followUpAuto ? (
              <>
                <AgentTurn>Deployed to staging again without asking.</AgentTurn>
                <UseReceipt use={{ ...request, place: displayPlace }} state="used" by={followUp.find(({ secret }) => secret.id === request.secrets[0]?.id)?.outcome.by ?? you} time="1s" />
                {settled.map(({ secret, outcome: decision }) => (
                  <UseReceipt key={secret.id} use={{ secrets: [secret], place: displayPlace }} state="used" by={decision.by} time="1s" />
                ))}
              </>
            ) : null}
            {secondAnswer !== null ? (
              <>
                <AgentTurn>{secondAnswer === "deny" ? "Second deployment did not run." : "Deployed to staging again."}</AgentTurn>
                <UseReceipt
                  use={{ ...request, place: displayPlace }}
                  state={secondAnswer === "deny" ? "declined" : "approved"}
                  by={you}
                  scope={secondAnswer === "deny" ? undefined : secondAnswer}
                />
              </>
            ) : null}
          </>
        ) : answer === "deny" ? (
          <>
            <AgentTurn>Staging deployment did not run.</AgentTurn>
            <UseReceipt use={{ ...request, place: displayPlace }} state="declined" by={you} />
          </>
        ) : <AgentTurn>The staging deployment needs four private values.</AgentTurn>}
      </div>
    </ChatFrame>
  );
}

function ChatManyValues() {
  const [policy, setPolicy] = useState<PolicyName>("open");
  const [run, setRun] = useState(0);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PolicyTabs value={policy} onChange={setPolicy} only={["open", "balanced", "trusting"]} />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setRun((value) => value + 1)}>Reset</Button>
      </div>
      <Compare today={<TodayRun key={run} />} proposed={<ProposedRun key={`${policy}:${run}`} policyName={policy} />} />
      <Notes items={[
        "One answer covers every value that still needs your approval, instead of confirming four dense blocks.",
        "Under Trusted sources, Engineering’s pre-approved keys stay visible as Already allowed and aren’t asked again.",
        "The strictest limit among the asked values applies to the whole answer — pasted keys cap it at this chat.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-many-values",
  group: "In chat",
  title: "Four values in one run",
  summary: "One command needs four values from three sources, each under a different rule.",
  built: true,
  Component: ChatManyValues,
});
