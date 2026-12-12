import { useState } from "react";
import { Bell, KeyRound } from "lucide-react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Notes, Stage, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { ChatSecretsPill } from "../kit/chat-secrets-pill";
import { SecretUseCard } from "../kit/secret-use-card";
import { UseReceipt } from "../kit/use-receipt";
import { WhyStack } from "../kit/why-stack";
import {
  CHAT, FIRST_USE, MEMBERS, POLICIES, SECRETS, grantFor, placeName, resolve, secretNames,
  type OfferScope, type Outcome, type Use,
} from "../model";

type Scene = "needsApproval" | "approved" | "trusted" | "blocked";
type Answer = OfferScope | "deny";

const OPTIONS: Array<{ value: Scene; label: string }> = [
  { value: "needsApproval", label: "First run" },
  { value: "approved", label: "Previously approved" },
  { value: "trusted", label: "Allowed by team" },
  { value: "blocked", label: "Blocked by organization" },
];
const ROUTINE_USE: Use = { ...FIRST_USE, unattended: true };
const routineChat = { ...CHAT, grants: grantFor(ROUTINE_USE, "chat", CHAT) };
const member = MEMBERS.maya;
const you = { layer: "member", name: "You" } as const;

function forRoutine(outcome: Outcome): Outcome {
  return {
    ...outcome,
    offers: outcome.offers.map((offer) => {
      const lockedReason = offer.lockedReason?.replace("one chat", "one routine");
      return offer.scope === "chat"
        ? {
            ...offer,
            label: "Allow for this routine",
            covers: `${secretNames(ROUTINE_USE.secrets)} for any command in this routine.`,
            ...(lockedReason ? { lockedReason } : {}),
          }
        : lockedReason
          ? { ...offer, lockedReason }
          : offer;
    }),
    trace: outcome.trace.map((step) =>
      step.layer.layer === "chat"
        ? { ...step, layer: { layer: "chat", name: "This routine" }, text: step.text.replaceAll("this chat", "this routine") }
        : step,
    ),
  };
}

function RoutineReceipt({
  decision,
  time = "2s",
  action,
}: {
  decision: string;
  time?: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="group/receipt flex min-h-6.5 min-w-0 items-center gap-2 text-sm text-muted-foreground">
      <span className="inline-flex size-4 shrink-0 items-center justify-center">
        <KeyRound className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-1 items-baseline gap-2">
        <span className="min-w-0 truncate">
          Used <span className="font-mono">{secretNames(ROUTINE_USE.secrets)}</span> to run{" "}
          <span className="font-mono">{placeName(ROUTINE_USE.place)}</span>
        </span>
        <span className="max-w-1/2 shrink-0 truncate text-[11px] text-muted-foreground/80">
          {decision}
        </span>
      </span>
      <span className="shrink-0 whitespace-nowrap text-right text-[11px] tabular-nums text-muted-foreground/80">{time}</span>
      {action ? (
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={action.onClick}>
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}

function RunLabel({ children, divided = false }: { children: string; divided?: boolean }) {
  return (
    <p className={divided ? "mt-4 border-t border-border pt-3 text-xs font-medium text-muted-foreground" : "mb-1 text-xs font-medium text-muted-foreground"}>
      {children}
    </p>
  );
}

function ChatUnattended() {
  const [scene, setScene] = useState<Scene>("needsApproval");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [nextRun, setNextRun] = useState<"idle" | "auto" | "waitingAgain">("idle");
  const [revoked, setRevoked] = useState(false);
  const [requested, setRequested] = useState(false);

  function show(next: Scene) {
    setScene(next);
    setAnswer(null);
    setNextRun("idle");
    setRevoked(false);
    setRequested(false);
  }

  const policy = scene === "trusted" ? POLICIES.trusting : scene === "blocked" ? POLICIES.locked : POLICIES.balanced;
  const chat = scene === "approved" && !revoked ? routineChat : CHAT;
  const rawOutcome = resolve({ policy, member, chat, use: ROUTINE_USE });
  const outcome = forRoutine(rawOutcome);
  const nextNightOutcome = forRoutine(resolve({ policy, member, chat: routineChat, use: ROUTINE_USE }));

  const waiting = (scene === "needsApproval" && outcome.waiting && answer === null) || nextRun === "waitingAgain";
  const status = outcome.result === "blocked"
    ? "Blocked by Acme"
    : waiting
      ? "Paused for approval"
      : answer === "deny"
        ? "Skipped"
        : nextRun === "auto"
          ? "Next run finished without asking"
          : scene === "trusted"
            ? "Allowed by Engineering"
            : "Report ready";

  function handleAnswer(choice: Answer) {
    if (choice === "deny" || outcome.offers.some(({ scope, available }) => scope === choice && available)) {
      setAnswer(choice);
      setNextRun("idle");
    }
  }

  function simulateNextNight() {
    if (answer === "chat") {
      setNextRun("auto");
    } else if (answer === "once") {
      setAnswer(null);
      setNextRun("waitingAgain");
    }
  }

  const pillItems = scene === "approved" && !revoked
    ? [{ secret: SECRETS.freestyle, scope: "chat" as const, by: you, where: "Any command in this routine", uses: 4 }]
    : scene === "trusted" && outcome.result === "auto"
      ? [{ secret: SECRETS.freestyle, scope: "chat" as const, by: outcome.by, where: "Any command in this routine", uses: 4 }]
      : scene === "needsApproval" && answer === "chat"
        ? [{ secret: SECRETS.freestyle, scope: "chat" as const, by: you, where: "Any command in this routine", uses: nextRun === "auto" ? 2 : 1 }]
        : [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex w-full max-w-[760px] flex-wrap items-center justify-between gap-2">
        <StateTabs label="Routine state" value={scene} onChange={show} options={OPTIONS} />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => show("needsApproval")}>Reset</Button>
      </div>
      <Stage label="Nightly VM report" hint={status} className="w-full max-w-[760px]">
        {waiting ? (
          <div
            role="status"
            aria-label="Notification"
            className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/50 px-3 py-2 text-sm"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Bell className="size-4 shrink-0 text-amber-11" strokeWidth={1.5} aria-hidden="true" />
              <span className="truncate font-medium text-foreground">Nightly VM report is waiting for you</span>
            </div>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              {nextRun === "waitingAgain" ? "Next night, 2:00 AM" : "2:00 AM"}
            </span>
          </div>
        ) : null}
        <ChatFrame
          height={500}
          pills={pillItems.length > 0 ? (
            <ChatSecretsPill
              items={pillItems}
              onStop={scene === "approved" ? () => setRevoked(true) : undefined}
            />
          ) : undefined}
          dock={waiting ? (
            <SecretUseCard use={ROUTINE_USE} outcome={outcome} onAnswer={handleAnswer} />
          ) : null}
        >
          <UserTurn>Summarize my Freestyle VMs every night.</UserTurn>
          <AgentTurn>
            <div aria-live="polite" className="space-y-1.5">
              {scene === "blocked" && outcome.result === "blocked" ? (
                <>
                  <RunLabel>Last night, 2:00 AM</RunLabel>
                  <UseReceipt
                    use={ROUTINE_USE}
                    state="blocked"
                    by={outcome.by}
                    action={{ label: requested ? "Undo" : "Request access", onClick: () => setRequested(!requested) }}
                  />
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-6 text-xs text-muted-foreground">
                    <span>Secrets may not be given to programs. An admin of {policy.name} can change this.</span>
                    <WhyStack trace={outcome.trace} variant="popover" triggerLabel="Why was this blocked?" />
                  </div>
                  {requested ? (
                    <p role="status" className="pl-6 text-xs text-muted-foreground">Requested today</p>
                  ) : null}
                  <p className="pt-1 text-sm text-foreground">
                    Nightly report did not run because <code className="font-mono">{SECRETS.freestyle.name}</code> is blocked for programs.
                  </p>
                </>
              ) : scene === "trusted" && outcome.result === "auto" ? (
                <>
                  <RunLabel>Last night, 2:00 AM</RunLabel>
                  <UseReceipt use={ROUTINE_USE} state="used" by={outcome.by} time="2s" />
                  <div className="pl-4">
                    <WhyStack trace={outcome.trace} variant="popover" triggerLabel="Why wasn't I asked?" />
                  </div>
                  <p className="pt-1 text-sm text-foreground">
                    Nightly report ready: 4 VMs running, 2 idle for over 7 days.
                  </p>
                </>
              ) : scene === "approved" ? (
                <>
                  <RunLabel>Last night, 2:00 AM</RunLabel>
                  <RoutineReceipt
                    decision={nextNightOutcome.summary.replace("this chat.", "this routine")}
                    action={{ label: revoked ? "Undo" : "Ask me next time", onClick: () => setRevoked(!revoked) }}
                  />
                  {revoked ? (
                    <p role="status" className="pl-6 text-xs text-muted-foreground">
                      Stopped for this routine. The next run will pause and ask you.
                    </p>
                  ) : null}
                  <p className="pt-1 text-sm text-foreground">
                    Nightly report ready: 4 VMs running, 2 idle for over 7 days.
                  </p>
                </>
              ) : waiting ? (
                <>
                  <RunLabel>{nextRun === "waitingAgain" ? "Next night, 2:00 AM" : "Tonight, 2:00 AM"}</RunLabel>
                  <Step icon="file" label="Wrote the VM summary script" meta="2s" />
                  <UseReceipt use={ROUTINE_USE} state="waiting" by={outcome.by} />
                  {nextRun === "waitingAgain" ? (
                    <p className="pl-6 text-xs text-muted-foreground">
                      Your previous approval was for one run only, so tonight paused again.
                    </p>
                  ) : null}
                </>
              ) : answer === "deny" ? (
                <>
                  <RunLabel>Tonight, 2:00 AM</RunLabel>
                  <UseReceipt use={ROUTINE_USE} state="declined" by={you} />
                  <p className="pt-1 text-sm text-foreground">
                    Skipped tonight’s report without using <code className="font-mono">{SECRETS.freestyle.name}</code>.
                  </p>
                  <div className="pt-1">
                    <Button type="button" variant="outline" size="xs" onClick={() => show("needsApproval")}>
                      Run again
                    </Button>
                  </div>
                </>
              ) : answer ? (
                <>
                  <RunLabel>Tonight, 2:00 AM</RunLabel>
                  {answer === "chat" ? (
                    <RoutineReceipt decision="You allowed for this routine" />
                  ) : (
                    <UseReceipt use={ROUTINE_USE} state="approved" by={you} scope={answer} time="2s" />
                  )}
                  <p className="pt-1 text-sm text-foreground">
                    Nightly report ready: 4 VMs running, 2 idle for over 7 days.
                  </p>
                  {nextRun === "auto" ? (
                    <>
                      <RunLabel divided>Next night, 2:00 AM</RunLabel>
                      <RoutineReceipt decision="Allowed by you for this routine" />
                      <p className="pt-1 text-sm text-foreground">
                        Nightly report ready: 4 VMs running, 1 idle for over 7 days.
                      </p>
                    </>
                  ) : (
                    <div className="pt-1">
                      <Button type="button" variant="outline" size="xs" onClick={simulateNextNight}>
                        Simulate next nightly run
                      </Button>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </AgentTurn>
        </ChatFrame>
      </Stage>
      <Notes items={[
        "An approval can cover one routine, just as it can cover one chat.",
        "When nobody is at the desk, the run pauses instead of failing and sends one notification.",
        "Once approved for the routine or allowed by a team, later runs finish without asking and leave a receipt.",
        "If the organization blocks the key, the run stops with a neutral lock and names who can change it.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-unattended",
  group: "In chat",
  title: "Nobody at the desk",
  summary: "A scheduled routine or a Slack task needs a secret while the person is away.",
  built: true,
  Component: ChatUnattended,
});
