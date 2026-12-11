import { useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Metric, Notes } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { ChatSecretsPill } from "../kit/chat-secrets-pill";
import type { UseReceiptProps } from "../kit/contracts";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import { CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, placeName, resolve, type Member, type OfferScope } from "../model";

const FOLLOWUP_USE = {
  ...FIRST_USE,
  place: {
    ...PLACES.stopIdle,
    command: PLACES.stopIdle.command.slice(0, 2).concat((PLACES.stopIdle.command[2] ?? "").replace("stop_idle_vms.py", "verify_vms.py")),
  },
};

const RUNS = [
  { use: FIRST_USE, request: TODAY.firstRun },
  { use: { ...FIRST_USE, place: PLACES.listVms }, request: TODAY.secondRun },
  { use: { ...FIRST_USE, place: PLACES.stopIdle }, request: TODAY.thirdRun },
];
const FRAME_HEIGHT = 760;
const FRAME_CLASS = "[&>[role=region]]:flex-col";
const YOU = { layer: "member", name: "You" } as const;
const PREVIEW_CHAT = { ...CHAT, grants: grantFor(FIRST_USE, "chat", CHAT) };
const CHAT_CARD_COUNT = RUNS.filter(({ use }, index) => resolve({
  policy: POLICIES.open, member: MEMBERS.maya, chat: index === 0 ? CHAT : PREVIEW_CHAT, use,
}).result === "ask").length;

type TodayAnswer = "run" | "always" | "always_everywhere" | "skip";
const TODAY_ANSWERS: Partial<Record<string, TodayAnswer>> = {
  "session-computer-credential-allow": "run",
  "session-computer-credential-always": "always",
  "session-computer-credential-always-everywhere": "always_everywhere",
  "session-computer-credential-dismiss": "skip",
};

function TaskTurns() {
  return (
    <>
      <UserTurn>Summarize my Freestyle VMs and stop the idle ones.</UserTurn>
      <AgentTurn>I’ll check which VMs have been idle for at least a week.</AgentTurn>
    </>
  );
}

function TodayTask({ index, advance, onAnswer }: { index: number; advance: () => void; onAnswer: () => void }) {
  const [answers, setAnswers] = useState<TodayAnswer[]>([]);
  const run = RUNS[index];
  const answer = answers[index];
  const done = index >= RUNS.length;

  function answerLocally(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const testId = event.target.closest("button[data-testid]")?.getAttribute("data-testid");
    const next = testId ? TODAY_ANSWERS[testId] : undefined;
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    setAnswers((previous) => [...previous, next]);
    onAnswer();
  }

  function handlePasteSubmit(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.dataset.testid !== "session-computer-credential-paste") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.querySelector<HTMLButtonElement>('[data-testid="session-computer-credential-allow"]')?.click();
  }

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ChatFrame
        height={FRAME_HEIGHT}
        className={FRAME_CLASS}
        dock={run && !answer ? (
          <div onClickCapture={answerLocally} onKeyDownCapture={handlePasteSubmit} className="border-b border-dls-border [&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent">
            <TodayCard key={run.request.id} request={run.request} />
          </div>
        ) : undefined}
      >
        <TaskTurns />
        <div className="flex flex-col gap-1" aria-live="polite">
          {answers.map((choice, step) => {
            const entry = RUNS[step];
            if (!entry) return null;
            return (
              <Step key={entry.request.id} icon="terminal" label={
                <>{choice === "skip" ? "Skipped" : "Ran"} <code className="font-mono">{placeName(entry.use.place)}</code></>
              } meta={choice === "always" || choice === "always_everywhere" ? "This exact command allowed" : undefined} />
            );
          })}
          {done ? (
            <AgentTurn>
              {answers.some((choice) => choice === "skip")
                ? "Stopped before running every script."
                : "Finished all 3 scripts after asking 3 separate times."}
            </AgentTurn>
          ) : null}
        </div>
      </ChatFrame>
      <div className="flex h-8 items-center justify-end gap-2">
        {!done ? (
          <Button type="button" size="sm" variant="outline" disabled={!answer} onClick={advance}>
            {index === RUNS.length - 1 ? "Finish" : "Next script"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type Progress = {
  index: number;
  chat: typeof CHAT;
  member: Member;
  receipts: UseReceiptProps[];
  followup?: boolean;
  stopped?: boolean;
  declined?: boolean;
  promptsShown: number;
};

const INITIAL_PROGRESS: Progress = {
  index: 0,
  chat: CHAT,
  member: MEMBERS.maya,
  receipts: [],
  promptsShown: 1,
};

function computeProposedHint(progress: Progress): string {
  const { index, chat, member, followup, stopped, declined, promptsShown } = progress;
  const runList = followup ? [...RUNS.map(({ use }) => use), FOLLOWUP_USE] : RUNS.map(({ use }) => use);
  const use = declined ? undefined : runList[index];
  const outcome = use ? resolve({ policy: POLICIES.open, member, chat, use }) : undefined;
  const working = outcome?.result === "auto";
  const allThreeDone = !declined && index >= RUNS.length && !use;
  if (declined) return "Declined";
  if (stopped && !use) return "Stopped — next script asks";
  if (use && outcome?.result === "ask") return promptsShown > 1 ? `Prompt ${promptsShown} — asked again` : "Waiting for your answer";
  if (working) return "Running without asking";
  if (allThreeDone) return promptsShown === 1 ? "1 prompt for 3 scripts" : `${promptsShown} prompts shown`;
  return "Waiting for your answer";
}

function ProposedTask({ progress, onProgress, onInteract }: { progress: Progress; onProgress: (next: Progress) => void; onInteract: () => void }) {
  const timerRef = useRef<number | null>(null);
  const { index, chat, member, receipts, followup, stopped, declined, promptsShown } = progress;
  const runList = followup ? [...RUNS.map(({ use }) => use), FOLLOWUP_USE] : RUNS.map(({ use }) => use);
  const use = declined ? undefined : runList[index];
  const outcome = use ? resolve({ policy: POLICIES.open, member, chat, use }) : undefined;
  const working = outcome?.result === "auto";
  const allThreeDone = !declined && index >= RUNS.length && !use;
  const atStart = index === 0 && receipts.length === 0 && !declined;

  function clearTimer() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function scheduleAuto(next: Progress) {
    clearTimer();
    const list = next.followup ? [...RUNS.map(({ use: u }) => u), FOLLOWUP_USE] : RUNS.map(({ use: u }) => u);
    const nextUse = next.declined ? undefined : list[next.index];
    if (!nextUse) return;
    const decision = resolve({ policy: POLICIES.open, member: next.member, chat: next.chat, use: nextUse });
    if (decision.result !== "auto") return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const updated: Progress = {
        ...next,
        index: next.index + 1,
        receipts: [...next.receipts, { use: nextUse, state: "used", by: decision.by, time: "1s" }],
      };
      onProgress(updated);
      scheduleAuto(updated);
    }, 450);
  }

  function answer(choice: OfferScope | "deny") {
    if (!use || outcome?.result !== "ask") return;
    if (choice !== "deny" && !outcome.offers.some(({ scope, available }) => scope === choice && available)) return;
    onInteract();
    if (choice === "deny") {
      clearTimer();
      onProgress({ ...progress, declined: true, receipts: [...progress.receipts, { use, state: "declined", by: YOU }] });
      return;
    }
    const nextChat = choice === "chat" ? { ...progress.chat, grants: grantFor(use, "chat", CHAT) } : progress.chat;
    const nextMember = choice === "workspace" ? { ...progress.member, grants: grantFor(use, "workspace", CHAT) } : progress.member;
    const list = progress.followup ? [...RUNS.map(({ use: u }) => u), FOLLOWUP_USE] : RUNS.map(({ use: u }) => u);
    const upcoming = list[index + 1];
    const upcomingAsks = upcoming
      ? resolve({ policy: POLICIES.open, member: nextMember, chat: nextChat, use: upcoming }).result === "ask"
      : false;
    const next: Progress = {
      ...progress,
      index: index + 1,
      chat: nextChat,
      member: nextMember,
      stopped: false,
      promptsShown: progress.promptsShown + (upcomingAsks ? 1 : 0),
      receipts: [...progress.receipts, { use, state: "approved", by: YOU, scope: choice, time: "1s" }],
    };
    onProgress(next);
    scheduleAuto(next);
  }

  function stopAllowing(secretId: string) {
    onInteract();
    clearTimer();
    const nextChat = { ...progress.chat, grants: progress.chat.grants.filter((grant) => grant.secretId !== secretId) };
    const nextMember = { ...progress.member, grants: progress.member.grants.filter((grant) => grant.secretId !== secretId) };
    const list = progress.followup ? [...RUNS.map(({ use: u }) => u), FOLLOWUP_USE] : RUNS.map(({ use: u }) => u);
    const upcoming = list[progress.index];
    const willAsk = Boolean(upcoming && resolve({ policy: POLICIES.open, member: nextMember, chat: nextChat, use: upcoming }).result === "ask");
    onProgress({
      ...progress,
      chat: nextChat,
      member: nextMember,
      stopped: true,
      promptsShown: progress.promptsShown + (willAsk ? 1 : 0),
    });
  }

  function runFollowup() {
    if (working || use) return;
    onInteract();
    const decision = resolve({ policy: POLICIES.open, member: progress.member, chat: progress.chat, use: FOLLOWUP_USE });
    const next: Progress = {
      ...progress,
      followup: true,
      index: RUNS.length,
      promptsShown: progress.promptsShown + (decision.result === "ask" ? 1 : 0),
    };
    onProgress(next);
    scheduleAuto(next);
  }

  function playOrReplay() {
    onInteract();
    if (atStart) {
      answer("chat");
      return;
    }
    clearTimer();
    onProgress(INITIAL_PROGRESS);
  }

  const activeGrant = chat.grants[0] ?? member.grants[0];
  const activeOutcome = activeGrant && resolve({ policy: POLICIES.open, member, chat, use: FIRST_USE });
  const active = activeOutcome && activeOutcome.result === "auto" ? activeOutcome : undefined;
  const latestAllowed = receipts.findLastIndex((receipt) => receipt.state === "used" || receipt.state === "approved");

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ChatFrame
        height={FRAME_HEIGHT}
        className={FRAME_CLASS}
        working={working}
        dock={use && outcome?.result === "ask" ? (
          <SecretUseCard
            key={`${index}-${promptsShown}`}
            use={use}
            outcome={outcome}
            onAnswer={answer}
            notice={stopped ? { tone: "neutral", text: "You stopped allowing this key, so this script asks again." } : undefined}
          />
        ) : undefined}
        pills={active && activeGrant ? (
          <ChatSecretsPill items={[{
            secret: SECRETS.freestyle,
            scope: activeGrant.scope,
            by: active.by,
            uses: receipts.filter(({ state }) => state === "used" || state === "approved").length,
            where: activeGrant.scope === "chat" ? "Any command in this chat" : "Any command in this workspace",
          }]} onStop={stopAllowing} />
        ) : undefined}
      >
        <TaskTurns />
        <div className="flex flex-col gap-1.5" aria-live="polite">
          {receipts.map((receipt, step) => {
            const showStop = Boolean(active && step === latestAllowed);
            return (
              <div
                key={step}
                className={showStop
                  ? "[&_[data-state]>span:nth-child(2)]:flex-col [&_[data-state]>span:nth-child(2)]:gap-0 [&_[data-state]>span:nth-child(2)>span]:max-w-full [&_[data-state]>span:nth-child(2)>span]:whitespace-normal [&_[data-state]>span:nth-child(2)>span]:wrap-anywhere [&_[data-state]_button]:opacity-100"
                  : "[&_[data-state]>span:nth-child(2)]:flex-col [&_[data-state]>span:nth-child(2)]:gap-0 [&_[data-state]>span:nth-child(2)>span]:max-w-full [&_[data-state]>span:nth-child(2)>span]:whitespace-normal [&_[data-state]>span:nth-child(2)>span]:wrap-anywhere"}
              >
                <UseReceipt {...receipt} action={showStop ? { label: "Stop allowing", onClick: () => stopAllowing(SECRETS.freestyle.id) } : undefined} />
              </div>
            );
          })}
          {working && use ? <Step icon="terminal" label={<>Running <code className="font-mono">{placeName(use.place)}</code></>} running /> : null}
          {allThreeDone ? (
            <AgentTurn>
              {followup
                ? "Verified: preview-old is stopped and api-dev and worker-2 are still running."
                : "Found 3 Freestyle VMs and stopped 1 idle VM (preview-old)."}
            </AgentTurn>
          ) : declined ? (
            <AgentTurn>I stopped before running the script.</AgentTurn>
          ) : null}
          {stopped && !use ? (
            <p className="text-xs text-muted-foreground">
              Stopped allowing <code className="font-mono">{SECRETS.freestyle.name}</code>. The next script will ask again.
            </p>
          ) : null}
        </div>
      </ChatFrame>
      <div className="flex h-8 items-center justify-end gap-2">
        {allThreeDone && !followup ? (
          <Button type="button" size="sm" variant={stopped ? "default" : "outline"} onClick={runFollowup}>
            Run follow-up script
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="outline" disabled={working} onClick={playOrReplay}>
          {atStart ? "Play task" : "Replay task"}
        </Button>
      </div>
    </div>
  );
}

function RepeatInChat() {
  const [todayIndex, setTodayIndex] = useState(0);
  const [replay, setReplay] = useState(0);
  const [interacted, setInteracted] = useState(false);
  const [progress, setProgress] = useState<Progress>(INITIAL_PROGRESS);
  const proposedHint = computeProposedHint(progress);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Metric label="Prompts shown for a 3-script task" today={RUNS.length} proposed={CHAT_CARD_COUNT} />
        <Button
          type="button"
          size="xs"
          variant="ghost"
          className="text-muted-foreground"
          disabled={!interacted && todayIndex === 0}
          onClick={() => {
            setTodayIndex(0);
            setInteracted(false);
            setProgress(INITIAL_PROGRESS);
            setReplay((value) => value + 1);
          }}
        >
          Reset
        </Button>
      </div>
      <Compare
        todayHint={todayIndex < RUNS.length ? `Prompt ${todayIndex + 1} of ${RUNS.length}` : `${RUNS.length} prompts shown`}
        proposedHint={proposedHint}
        today={<TodayTask key={`today-${replay}`} index={todayIndex} advance={() => setTodayIndex((index) => index + 1)} onAnswer={() => setInteracted(true)} />}
        proposed={<ProposedTask key={`proposed-${replay}`} progress={progress} onProgress={setProgress} onInteract={() => setInteracted(true)} />}
      />
      <Notes items={[
        "Today’s approval only matches one exact command line, so each new script asks again.",
        "Allowing for this chat covers the same key across scripts in this chat, and Stop allowing revokes it immediately.",
        "Every use still leaves a receipt in chat and is recorded in the audit log.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-repeat-in-chat",
  group: "In chat",
  title: "The same key, three scripts",
  summary: "The agent writes three scripts in one task. Today asks three times; proposed asks once and can be stopped anytime.",
  built: true,
  Component: RepeatInChat,
});
