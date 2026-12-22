import { useState, type MouseEvent } from "react";
import { AlertTriangle, ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

import { defineCase } from "../case";
import { Compare, Notes, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { ChatSecretsPill } from "../kit/chat-secrets-pill";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import {
  CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, line, placeName, resolve,
  type Outcome, type Use,
} from "../model";

const OPTIONS = [
  { value: "hidden", label: "Hidden characters" },
  { value: "production", label: "Production value" },
  { value: "hands-off", label: "Don't ask in this chat" },
] as const;
type Scenario = typeof OPTIONS[number]["value"];
type Answer = "once" | "deny";

const hiddenRequest = TODAY.hidden.credential?.use;
const hiddenCommand = hiddenRequest?.kind === "run" ? hiddenRequest.command : PLACES.summarize.command;
const hiddenUse: Use = { ...FIRST_USE, place: { ...PLACES.summarize, command: hiddenCommand } };
const routineDevUse: Use = { ...FIRST_USE, place: PLACES.listVms };
const productionUse: Use = { secrets: [SECRETS.stripeLive], place: PLACES.stopIdle };
const productionRequest = {
  ...TODAY.thirdRun,
  id: "prototype-production-script",
  credential: {
    ...TODAY.thirdRun.credential,
    fills: [{ field: `$${SECRETS.stripeLive.name}`, command: SECRETS.stripeLive.source.command }],
  },
};
const you = { layer: "member", name: "You" } as const;
const hiddenCount = (hiddenCommand.join("").match(/\u200B/g) ?? []).length;
const hiddenReason = "OpenWork only allows one run when a command contains hidden characters.";
const productionReason = "OpenWork requires a new approval each time a production value is used.";
const chatHeight = 760;

const COMPARE_HINTS: Record<Scenario, { today: string; proposed: string }> = {
  hidden: { today: "Standing approvals stay available", proposed: "Allow once only" },
  production: { today: "No production warning", proposed: "Safe default: Don't allow" },
  "hands-off": { today: "No hands-off mode", proposed: "Paused for production value" },
};

function HiddenDetails() {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1.5 rounded-sm text-dls-secondary hover:text-dls-text focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight aria-hidden="true" size={14} strokeWidth={1.5} className="transition-transform duration-150 ease-out group-data-panel-open:rotate-90 motion-reduce:transition-none" />
        Technical details
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-1 space-y-1 font-mono font-normal text-dls-secondary wrap-anywhere">
        <p dir="ltr" className="text-dls-text">
          {line(hiddenCommand).split("\u200B").map((part, index) => (
            <span key={index}>
              {index > 0 ? <mark className="rounded bg-amber-3 px-0.5 text-amber-11">&lt;U+200B&gt;</mark> : null}
              {part}
            </span>
          ))}
        </p>
        <p dir="ltr">{line(SECRETS.freestyle.source.command)}</p>
        <p>As ${SECRETS.freestyle.name}</p>
      </CollapsibleContent>
    </Collapsible>
  );
}

function WarningCallout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2 rounded-md border-l-2 border-amber-8 bg-amber-2 px-2.5 py-1.5 text-amber-11">
      <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} />
      <span>{children}</span>
    </div>
  );
}

function ProductionActions({ outcome, onAnswer }: { outcome: Outcome; onAnswer: (answer: Answer) => void }) {
  const onceOffer = outcome.offers.find(({ scope, available }) => scope === "once" && available);

  return (
    <div className="flex flex-wrap items-center justify-end gap-2 border-b border-dls-border px-4 pb-3">
      {onceOffer ? (
        <Button type="button" variant="outline" size="sm" onClick={() => onAnswer("once")}>Allow once</Button>
      ) : null}
      <Button type="button" size="sm" onClick={() => onAnswer("deny")}>
        Don't allow <kbd className="font-mono text-xs opacity-70" aria-hidden="true">⏎</kbd>
      </Button>
    </div>
  );
}

function SuspiciousCase() {
  const [scenario, setScenario] = useState<Scenario>("hidden");
  const [proposedAnswer, setProposedAnswer] = useState<Answer | null>(null);
  const [todayAnswer, setTodayAnswer] = useState<"declined" | "once" | "chat" | "everywhere" | null>(null);
  const [replay, setReplay] = useState(0);
  const hidden = scenario === "hidden";
  const handsOff = scenario === "hands-off";
  const use = hidden ? hiddenUse : productionUse;
  const chat = {
    ...CHAT,
    handsOff,
    grants: handsOff ? [...grantFor(routineDevUse, "chat", CHAT), ...grantFor(use, "chat", CHAT)] : CHAT.grants,
  };
  const input = { policy: POLICIES.open, member: MEMBERS.maya, use };
  const normal = resolve({ ...input, chat });
  const devOutcome = resolve({ policy: POLICIES.open, member: MEMBERS.maya, chat, use: routineDevUse });
  const review = normal.result === "auto" ? resolve({ ...input, chat: { ...chat, handsOff: false, grants: [] } }) : normal;
  const onceOnly = { reason: hidden ? hiddenReason : productionReason };
  const outcome: Outcome = {
    ...review,
    trace: review.trace.map((step) => step.decisive && step.effect === "asks" ? { ...step, text: onceOnly.reason } : step),
  };
  const request = hidden ? TODAY.hidden : productionRequest;
  const task = hidden ? "Summarize my Freestyle VMs." : "Stop my Freestyle VMs that have been idle for a week.";
  const script = hidden ? "Wrote the VM summary script" : "Wrote the script to stop idle VMs";
  const hints = COMPARE_HINTS[scenario];

  function reset() {
    setProposedAnswer(null);
    setTodayAnswer(null);
    setReplay((current) => current + 1);
  }

  function changeScenario(next: Scenario) {
    setScenario(next);
    reset();
  }

  function answerToday(event: MouseEvent<HTMLDivElement>) {
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    switch (button?.dataset.testid) {
      case "session-computer-credential-dismiss": setTodayAnswer("declined"); break;
      case "session-computer-credential-allow": setTodayAnswer("once"); break;
      case "session-computer-credential-always": setTodayAnswer("chat"); break;
      case "session-computer-credential-always-everywhere": setTodayAnswer("everywhere"); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  const card = outcome.result === "ask" && !proposedAnswer ? (
    <div
      key={replay}
      className={hidden
        ? "[&_[data-slot=collapsible]:not([data-hidden-details]_*)]:hidden"
        : "[&_[data-testid=prototype-secret-use-card]]:border-b-0 [&_[data-testid=prototype-secret-use-card]>div>div:last-child]:hidden"}
      onKeyDownCapture={(event) => {
        if (!hidden && event.key === "Enter" && event.target instanceof HTMLElement && event.target.dataset.testid === "prototype-secret-use-card") {
          event.preventDefault();
          event.stopPropagation();
          setProposedAnswer("deny");
        }
      }}
    >
      <SecretUseCard
        use={use}
        outcome={outcome}
        onceOnly={onceOnly}
        notice={{
          tone: "warning",
          text: hidden ? (
            <div className="space-y-1.5">
              <WarningCallout>
                This command contains {hiddenCount} hidden characters. Inspect Technical details before allowing.
              </WarningCallout>
              <div data-hidden-details className="font-normal text-dls-secondary">
                <HiddenDetails />
              </div>
            </div>
          ) : handsOff && normal.result === "auto" ? (
            <WarningCallout>
              Asked anyway: <code className="font-mono">{SECRETS.stripeLive.name}</code> is a production value. Hands-off mode never covers production values.
            </WarningCallout>
          ) : (
            <WarningCallout>
              <code className="font-mono">{SECRETS.stripeLive.name}</code> is a production value. The agent wrote <code className="font-mono">{placeName(productionUse.place)}</code> in this chat.
            </WarningCallout>
          ),
        }}
        onAnswer={(answer) => {
          if (answer === "once" || answer === "deny") setProposedAnswer(answer);
        }}
      />
      {!hidden ? <ProductionActions outcome={outcome} onAnswer={setProposedAnswer} /> : null}
    </div>
  ) : null;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StateTabs label="Request" options={[...OPTIONS]} value={scenario} onChange={changeScenario} />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={reset}>Reset</Button>
      </div>
      <Compare
        todayHint={hints.today}
        proposedHint={hints.proposed}
        today={(
          <ChatFrame height={chatHeight} dock={todayAnswer ? undefined : (
            <div
              key={replay}
              onClickCapture={answerToday}
              onKeyDownCapture={(event) => {
                if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.type === "checkbox" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                event.stopPropagation();
                const run = event.currentTarget.querySelector<HTMLButtonElement>('[data-testid="session-computer-credential-allow"]');
                if (run && !run.disabled) setTodayAnswer("once");
              }}
              className="[&>div]:rounded-none [&>div]:border-0"
            >
              <TodayCard request={request} />
            </div>
          )}>
            <UserTurn>{task}</UserTurn>
            <Step icon="file" label={script} meta="2s" />
            {todayAnswer ? <Step icon="terminal" label={
              todayAnswer === "declined" ? "Command not run" : todayAnswer === "once" ? "Command ran once"
                : todayAnswer === "chat" ? "Allowed this exact command in this chat" : "Allowed this exact command in every chat"
            } /> : null}
          </ChatFrame>
        )}
        proposed={(
          <ChatFrame
            height={chatHeight}
            dock={card}
            pills={handsOff ? (
              <ChatSecretsPill
                items={[{
                  secret: SECRETS.freestyle,
                  scope: "chat",
                  by: you,
                  where: "Any command in this chat",
                  uses: 1,
                }]}
                handsOff
                onHandsOffChange={(next) => { if (!next) changeScenario("production"); }}
              />
            ) : undefined}
          >
            <UserTurn>{task}</UserTurn>
            <div className="space-y-0.5">
              {handsOff && devOutcome.result === "auto" ? (
                <UseReceipt use={routineDevUse} state="used" by={devOutcome.by} time="2s" />
              ) : null}
              <Step icon="file" label={script} meta="2s" />
            </div>
            <div aria-live="polite" className="mt-1 space-y-1">
              {proposedAnswer ? (
                <>
                  <UseReceipt
                    use={use}
                    by={you}
                    state={proposedAnswer === "deny" ? "declined" : "approved"}
                    scope="once"
                    time={proposedAnswer === "once" ? "1s" : undefined}
                  />
                  <AgentTurn>
                    {proposedAnswer === "deny"
                      ? hidden
                        ? "Stopped without running the command."
                        : <>Stopped without using <code className="font-mono">{SECRETS.stripeLive.name}</code>.</>
                      : hidden
                        ? "Ran the summary script once."
                        : <>Ran <code className="font-mono">{placeName(productionUse.place)}</code> once.</>}
                  </AgentTurn>
                </>
              ) : null}
            </div>
          </ChatFrame>
        )}
      />
      <Notes items={[
        "A standing approval never covers hidden characters or a value marked production.",
        "Production requests make Don't allow the default action and name both the value and the script.",
        "Even with Don't ask in this chat turned on, production values still pause and ask.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-suspicious",
  group: "In chat",
  title: "A request that looks wrong",
  summary: "Hidden characters in a command, or a secret a script has no clear reason to need.",
  built: true,
  Component: SuspiciousCase,
});
