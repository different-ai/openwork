import { useState, type MouseEvent } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Notes } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import { CHAT, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, resolve, type LayerRef, type OfferScope, type Use } from "../model";

const stripeCheck: Use = { secrets: [SECRETS.stripeLive], place: PLACES.stripeApi };
const total = 3;
const frameHeight = 620;
const frameClassName = "[&>[role=region]>div]:md:px-4";
const you = { layer: "member", name: "You" } satisfies LayerRef;
type Answer = OfferScope | "deny";

function TodayDock({ onAnswer }: { onAnswer: (answer: Answer) => void }) {
  function captureAnswerBeforeDesktopBridge(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    const action = button?.dataset.testid;
    if (button?.disabled || (action !== "session-computer-credential-allow" && action !== "session-computer-credential-dismiss")) return;
    event.stopPropagation();
    onAnswer(action === "session-computer-credential-allow" ? "once" : "deny");
  }

  return (
    <div
      className="border-b border-dls-border [&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent"
      onClickCapture={captureAnswerBeforeDesktopBridge}
      onKeyDownCapture={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.type !== "checkbox") {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <TodayCard request={TODAY.orgAsk} />
    </div>
  );
}

function Transcript({ answers }: { answers: Answer[] }) {
  const done = answers.length === total;
  const approved = answers.filter((answer) => answer !== "deny").length;

  return (
    <>
      <UserTurn>Check the Stripe balance three times and tell me how many checks went through.</UserTurn>
      <AgentTurn>I’ll check the balance without making any changes to your Stripe account.</AgentTurn>
      <div className="space-y-1 [&_[data-testid=prototype-use-receipt]_.truncate]:whitespace-normal [&_[data-testid=prototype-use-receipt]_.truncate]:wrap-anywhere">
        {answers.map((answer, index) => (
          <UseReceipt key={index} use={stripeCheck} by={you} state={answer === "deny" ? "declined" : "approved"} scope={answer === "deny" ? undefined : answer} />
        ))}
      </div>
      <div role="status">
        {done ? <AgentTurn>Completed {approved} of {total} balance checks.</AgentTurn>
          : <Step icon="globe" label={`Balance check ${answers.length + 1} of ${total}`} />}
      </div>
    </>
  );
}

function OrgAlwaysAsk() {
  const [today, setToday] = useState<Answer[]>([]);
  const [proposed, setProposed] = useState<Answer[]>([]);
  const [replay, setReplay] = useState(0);
  const outcome = resolve({
    policy: POLICIES.trusting,
    member: MEMBERS.omar,
    chat: { ...CHAT, grants: proposed.flatMap((answer) => answer === "chat" ? grantFor(stripeCheck, "chat", CHAT) : []) },
    use: stripeCheck,
  });

  function answerProposed(answer: Answer) {
    if (outcome.result !== "ask" || (answer !== "deny" && !outcome.offers.some((offer) => offer.scope === answer && offer.available))) return;
    setProposed((answers) => answers.length < total ? [...answers, answer] : answers);
  }

  function reset() {
    setToday([]);
    setProposed([]);
    setReplay((count) => count + 1);
  }

  const progressHint = (answers: Answer[]) => (
    answers.length < total ? `Check ${answers.length + 1} of ${total}` : `${total} of ${total} answered`
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{MEMBERS.omar.name}, {outcome.by.name}</p>
        <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={reset}>Reset</Button>
      </div>
      <Compare
        todayHint={progressHint(today)}
        proposedHint={progressHint(proposed)}
        today={(
          <ChatFrame height={frameHeight} className={frameClassName} dock={today.length < total ? <TodayDock key={`${replay}-${today.length}`} onAnswer={(answer) => setToday((answers) => answers.length < total ? [...answers, answer] : answers)} /> : undefined}>
            <Transcript answers={today} />
          </ChatFrame>
        )}
        proposed={(
          <ChatFrame height={frameHeight} className={frameClassName} dock={proposed.length < total && outcome.result === "ask" ? <SecretUseCard key={`${replay}-${proposed.length}`} use={stripeCheck} outcome={outcome} onAnswer={answerProposed} /> : undefined}>
            <Transcript answers={proposed} />
          </ChatFrame>
        )}
      />
      <Notes items={[
        "Today, longer approvals disappear with no explanation.",
        `A lock line on the prompt names ${outcome.by.name} directly, instead of silently dropping longer approvals.`,
        "Every balance check still requires its own approval.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-org-always-ask",
  group: "Organization rules in chat",
  title: "The organization asks every time",
  summary: "An admin requires a fresh approval for every use.",
  built: true,
  Component: OrgAlwaysAsk,
});
