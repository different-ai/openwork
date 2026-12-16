import { useState, type KeyboardEvent, type MouseEvent } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Metric, Notes } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { ChatSecretsPill } from "../kit/chat-secrets-pill";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import { CHAT, FIRST_USE, MEMBERS, POLICIES, SECRETS, grantFor, placeName, resolve, type LayerRef, type OfferScope } from "../model";

const YOU: LayerRef = { layer: "member", name: "You" };

type TodayAnswer = "run" | "always" | "always_everywhere" | "skip";
const TODAY_ANSWERS: Partial<Record<string, TodayAnswer>> = {
  "session-computer-credential-allow": "run",
  "session-computer-credential-always": "always",
  "session-computer-credential-always-everywhere": "always_everywhere",
  "session-computer-credential-dismiss": "skip",
};

function OpeningTranscript() {
  return (
    <>
      <UserTurn>Summarize my Freestyle VMs.</UserTurn>
      <Step icon="file" label={<>Wrote <code className="font-mono">{placeName(FIRST_USE.place)}</code></>} />
    </>
  );
}

function ChatFirstUse() {
  const [answer, setAnswer] = useState<OfferScope | "deny" | null>(null);
  const [stopped, setStopped] = useState(false);
  const [todayAnswer, setTodayAnswer] = useState<TodayAnswer | null>(null);
  const chat = answer === "chat" && !stopped ? { ...CHAT, grants: grantFor(FIRST_USE, "chat", CHAT) } : CHAT;
  const member = answer === "workspace" && !stopped
    ? { ...MEMBERS.maya, grants: grantFor(FIRST_USE, "workspace", CHAT) }
    : MEMBERS.maya;
  const outcome = resolve({ policy: POLICIES.open, member, chat, use: FIRST_USE });
  const awaiting = answer === null && outcome.result === "ask";
  const declined = answer === "deny";
  const standingScope = !stopped && (answer === "chat" || answer === "workspace") ? answer : null;

  function answerToday(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const testId = event.target.closest("button[data-testid]")?.getAttribute("data-testid");
    const next = testId ? TODAY_ANSWERS[testId] : undefined;
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    setTodayAnswer(next);
  }

  function handleTodayPasteEnter(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.dataset.testid !== "session-computer-credential-paste") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.querySelector<HTMLButtonElement>('[data-testid="session-computer-credential-allow"]')?.click();
  }

  function reset() {
    setAnswer(null);
    setStopped(false);
    setTodayAnswer(null);
  }

  const proposedHint = answer === null
    ? "Asks which key goes where"
    : declined ? "Declined"
      : stopped ? "Stopped"
        : answer === "once" ? "Allowed once"
          : answer === "chat" ? "Allowed for this chat"
            : "Always allowed";

  const todayHint = todayAnswer === null
    ? "Approves one exact command"
    : todayAnswer === "skip" ? "Skipped"
      : todayAnswer === "run" ? "Ran once"
        : "Allowed for this exact command only";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <section className="flex flex-wrap gap-x-6 gap-y-2" aria-label="Prompt comparison">
          <Metric label="Sentences in the prompt" today={9} proposed={3} />
          <Metric label="Visible buttons" today={4} proposed={3} />
          <Metric
            label="Choices to weigh"
            today={<span title="Remember, paste instead, always in this chat, always in every chat, run">5</span>}
            proposed={<span title="Once, this chat, always">3</span>}
          />
        </section>
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" disabled={answer === null && todayAnswer === null} onClick={reset}>
          Reset
        </Button>
      </div>
      <Compare
        todayHint={todayHint}
        proposedHint={proposedHint}
        today={(
          <ChatFrame
            height={700}
            dock={todayAnswer === null ? (
              <div
                onClickCapture={answerToday}
                onKeyDownCapture={handleTodayPasteEnter}
                className="[&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent [&>div>div]:border-b!"
              >
                <TodayCard request={TODAY.firstRun} />
              </div>
            ) : undefined}
          >
            <OpeningTranscript />
            <div aria-live="polite">
              {todayAnswer === "skip" ? (
                <>
                  <Step icon="terminal" label={<>Skipped <code className="font-mono">{placeName(FIRST_USE.place)}</code></>} />
                  <AgentTurn>I didn’t check your Freestyle VMs.</AgentTurn>
                </>
              ) : todayAnswer !== null ? (
                <>
                  <Step
                    icon="terminal"
                    label={<>Ran <code className="font-mono">{placeName(FIRST_USE.place)}</code></>}
                    meta={todayAnswer === "run" ? "1s" : "Exact command allowed"}
                  />
                  <AgentTurn>You have three Freestyle VMs: two are running (api-dev, worker-2) and one has been idle for 12 days (preview-old).</AgentTurn>
                </>
              ) : null}
            </div>
          </ChatFrame>
        )}
        proposed={(
          <ChatFrame
            height={700}
            className="[&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:flex-wrap [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span:first-child]:whitespace-normal"
            dock={awaiting ? (
              <SecretUseCard
                use={FIRST_USE}
                outcome={outcome}
                onAnswer={(next) => {
                  if (next === "deny" || outcome.offers.some(({ scope, available }) => scope === next && available)) {
                    setStopped(false);
                    setAnswer(next);
                  }
                }}
              />
            ) : null}
            pills={standingScope ? (
              <ChatSecretsPill
                items={[{
                  secret: SECRETS.freestyle,
                  scope: standingScope,
                  by: outcome.result === "auto" ? outcome.by : YOU,
                  uses: 1,
                  where: standingScope === "chat" ? "Any command in this chat" : "Any command in this workspace",
                }]}
                onStop={() => setStopped(true)}
              />
            ) : undefined}
          >
            <OpeningTranscript />
            <div aria-live="polite">
              {answer !== null && answer !== "deny" ? (
                <>
                  <UseReceipt
                    use={FIRST_USE}
                    state="approved"
                    scope={answer}
                    by={outcome.result === "auto" ? outcome.by : YOU}
                    time="1s"
                    action={standingScope ? { label: "Stop allowing", onClick: () => setStopped(true) } : undefined}
                  />
                  <AgentTurn>
                    You have three Freestyle VMs: two are running (api-dev, worker-2) and one has been idle for 12 days (preview-old).
                  </AgentTurn>
                </>
              ) : declined ? (
                <>
                  <UseReceipt use={FIRST_USE} state="declined" by={YOU} />
                  <AgentTurn>I didn’t check your Freestyle VMs.</AgentTurn>
                </>
              ) : null}
            </div>
          </ChatFrame>
        )}
      />
      <Notes items={[
        "Asks which key goes where instead of approving one exact command line — so the next script in this chat won’t ask again.",
        "Full commands stay one click away under Technical details, and the model never sees the secret.",
        "The default button follows Maya’s setting (Ask once per chat); stricter or broader choices stay one click away.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-first-use",
  group: "In chat",
  title: "First use of a key",
  summary: "The screenshot’s prompt side by side: a script the agent wrote needs FREESTYLE_API_KEY from Infisical.",
  built: true,
  Component: ChatFirstUse,
});
