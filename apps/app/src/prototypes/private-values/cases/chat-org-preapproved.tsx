import { useState, type MouseEvent } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Notes } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import { WhyStack } from "../kit/why-stack";
import { CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, placeAction, placeName, resolve, type Grant, type OfferScope, type Use } from "../model";

const routineUses: Use[] = [FIRST_USE, { ...FIRST_USE, place: PLACES.listVms }, { ...FIRST_USE, place: PLACES.freestyleApi }];
const todayRequests = [TODAY.firstRun, TODAY.secondRun, TODAY.requestSite];
const checkUses = {
  freestyle: { ...FIRST_USE, place: PLACES.freestyleApi },
  stripe: { secrets: [SECRETS.stripeLive], place: PLACES.stripeApi },
} satisfies Record<string, Use>;
const routineOutcomes = routineUses.map((use) => resolve({ policy: POLICIES.trusting, member: MEMBERS.maya, chat: CHAT, use }));
const answerPrefix = "session-computer-credential-";
const frameHeight = 700;
const frameClass = "[&>[role=region]>div]:md:px-4";

type Answer = OfferScope | "deny";
type Check = { kind: keyof typeof checkUses; answer?: Answer };

function Task() {
  return <UserTurn>Summarize my Freestyle VMs and double-check the inventory.</UserTurn>;
}

function TodayChat({ answers, onAnswer }: { answers: boolean[]; onAnswer: (allowed: boolean) => void }) {
  const request = todayRequests[answers.length];

  function answerLocally(event: MouseEvent<HTMLDivElement>) {
    const testId = event.target instanceof Element ? event.target.closest("button")?.dataset.testid : undefined;
    if (!testId?.startsWith(answerPrefix)) return;
    const action = testId.slice(answerPrefix.length);
    if (!["allow", "always", "always-everywhere", "dismiss"].includes(action)) return;
    event.preventDefault();
    event.stopPropagation();
    onAnswer(action !== "dismiss");
  }

  return (
    <ChatFrame height={frameHeight} className={frameClass} dock={request && (
      <div key={request.id} onClickCapture={answerLocally} className="[&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent">
        <TodayCard request={{ ...request, credential: { ...request.credential, paste: false } }} />
      </div>
    )}>
      <Task />
      {answers.map((allowed, index) => {
        const place = routineUses[index].place;
        const name = placeName(place);
        const action = placeAction(place);
        return <Step key={index} icon={place.kind === "program" ? "terminal" : "globe"} label={
          allowed ? <>{place.kind === "program" ? "Ran " : "Sent a request to "}<code>{name}</code></> : <>Didn’t {action.slice(0, -name.length)}<code>{name}</code></>
        } />;
      })}
      {answers.length === todayRequests.length ? (
        <AgentTurn>
          {answers.every(Boolean) ? "Checked 4 Freestyle VMs; inventory matches." : `Completed ${answers.filter(Boolean).length} of ${todayRequests.length} steps.`}
        </AgentTurn>
      ) : null}
    </ChatFrame>
  );
}

function ChatOrgPreapproved() {
  const [todayAnswers, setTodayAnswers] = useState<boolean[]>([]);
  const [replay, setReplay] = useState(0);
  const [checks, setChecks] = useState<Check[]>([]);
  const [chatGrants, setChatGrants] = useState<Grant[]>([]);
  const [memberGrants, setMemberGrants] = useState<Grant[]>([]);
  const last = checks.at(-1);
  const pending = last && !last.answer ? last : undefined;
  const started = (kind: Check["kind"]) => checks.some((check) => check.kind === kind);
  const resolveCheck = (use: Use) => resolve({
    policy: POLICIES.trusting,
    member: { ...MEMBERS.maya, askAnyway: started("freestyle") ? [SECRETS.freestyle.id] : MEMBERS.maya.askAnyway, grants: memberGrants },
    chat: { ...CHAT, grants: chatGrants },
    use,
  });
  const pendingUse = pending && checkUses[pending.kind];
  const pendingOutcome = pendingUse && resolveCheck(pendingUse);

  function answer(answer: Answer) {
    if (!pendingUse || pendingOutcome?.result !== "ask") return;
    if (answer !== "deny" && !pendingOutcome.offers.some((offer) => offer.available && offer.scope === answer)) return;
    if (answer === "chat") setChatGrants([...chatGrants, ...grantFor(pendingUse, "chat", CHAT)]);
    if (answer === "workspace") setMemberGrants([...memberGrants, ...grantFor(pendingUse, "workspace", CHAT)]);
    setChecks(checks.map((check, index) => index === checks.length - 1 ? { ...check, answer } : check));
  }

  function addCheck(kind: Check["kind"]) {
    if (!pending && !started(kind)) setChecks([...checks, { kind }]);
  }

  function reset() {
    setReplay((current) => current + 1);
    setTodayAnswers([]);
    setChecks([]);
    setChatGrants([]);
    setMemberGrants([]);
  }

  const initialPrompts = routineOutcomes.filter(({ result }) => result === "ask").length;
  const teamName = routineOutcomes[0].by.name;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{MEMBERS.maya.name}, {teamName}</p>
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={reset}>Reset</Button>
      </div>
      <Compare
        todayHint={todayAnswers.length < todayRequests.length ? `Prompt ${todayAnswers.length + 1} of ${todayRequests.length}` : `${todayRequests.length} prompts answered`}
        proposedHint={initialPrompts === 0 ? "0 prompts for the Freestyle task" : `${initialPrompts} prompts`}
        today={<TodayChat key={replay} answers={todayAnswers} onAnswer={(allowed) => setTodayAnswers([...todayAnswers, allowed])} />}
        proposed={(
          <ChatFrame height={frameHeight} className={frameClass} dock={pending && pendingUse && pendingOutcome?.result === "ask" ? (
            <SecretUseCard key={pending.kind} use={pendingUse} outcome={pendingOutcome} onAnswer={answer} notice={pending.kind === "freestyle" ? { tone: "neutral", text: pendingOutcome.summary } : undefined} />
          ) : undefined}>
            <Task />
            <div className="space-y-1.5 [&_[data-testid=prototype-use-receipt]]:items-start [&_[data-testid=prototype-use-receipt]>span:first-child]:mt-0.5 [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:flex-col [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:gap-0 [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:max-w-full [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span:first-child]:whitespace-normal [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span:first-child]:wrap-anywhere">
              {routineUses.map((use, index) => {
                const outcome = routineOutcomes[index];
                const isLastRoutine = index === routineUses.length - 1;
                return (
                  <div key={index} className={isLastRoutine ? "[&_button]:opacity-100" : undefined}>
                    <UseReceipt
                      use={use}
                      by={outcome.by}
                      state={outcome.result === "auto" ? "used" : outcome.result === "blocked" ? "blocked" : "waiting"}
                      action={outcome.result === "auto" && !started("freestyle") && !pending ? { label: "Ask me next time", onClick: () => addCheck("freestyle") } : undefined}
                    />
                  </div>
                );
              })}
            </div>
            <AgentTurn>Checked 4 Freestyle VMs; inventory matches.</AgentTurn>
            <div aria-live="polite" className="mt-1 space-y-1.5 [&_[data-testid=prototype-use-receipt]]:items-start [&_[data-testid=prototype-use-receipt]>span:first-child]:mt-0.5 [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:flex-col [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:gap-0 [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:max-w-full [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span:first-child]:whitespace-normal [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span:first-child]:wrap-anywhere">
              {checks.map((check) => {
                const use = checkUses[check.kind];
                const outcome = resolveCheck(use);
                if (!check.answer) {
                  return <UseReceipt key={check.kind} use={use} by={outcome.by} state="waiting" />;
                }
                return <UseReceipt key={check.kind} use={use} by={outcome.by} state={check.answer === "deny" ? "declined" : "approved"} scope={check.answer === "deny" ? undefined : check.answer} />;
              })}
            </div>
            <div className="-ml-2 mt-3 flex flex-wrap items-center gap-2">
              <WhyStack trace={routineOutcomes[0].trace} variant="popover" triggerLabel="Why wasn’t I asked?" />
              {!started("stripe") && !pending ? (
                <Button type="button" size="xs" variant="outline" onClick={() => addCheck("stripe")}>Check the Stripe balance</Button>
              ) : null}
            </div>
          </ChatFrame>
        )}
      />
      <Notes items={[
        "An admin can allow trusted sources to run without asking.",
        "Every use still leaves a receipt in chat, and you can choose to be asked next time.",
        "Production keys still ask for approval every time.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-org-preapproved",
  group: "Organization rules in chat",
  title: "Allowed in advance by a team",
  summary: "An admin allows trusted sources to run without asking.",
  built: true,
  Component: ChatOrgPreapproved,
});
