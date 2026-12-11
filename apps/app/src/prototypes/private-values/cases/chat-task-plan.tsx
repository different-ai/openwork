import { EyeOff, Lock, SquareTerminal } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

import { defineCase } from "../case";
import { Notes, PolicyTabs, Stage } from "../kit/case-layout";
import { AgentTurn, ChatFrame, UserTurn } from "../kit/chat-frame";
import type { UseReceiptProps } from "../kit/contracts";
import { SecretUseCard } from "../kit/secret-use-card";
import { UseReceipt } from "../kit/use-receipt";
import {
  CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS,
  grantFor, placeName, resolve, sourceLabel,
  type Chat, type Member, type OfferScope, type Outcome, type Use,
} from "../model";

const FREESTYLE_SITE: Use = { ...FIRST_USE, place: PLACES.freestyleApi };
const GITHUB_SITE: Use = { secrets: [SECRETS.github], place: { kind: "request", method: "GET", url: "https://github.example.com/user/repos" } };
const STRIPE_SITE: Use = { secrets: [SECRETS.stripeLive], place: PLACES.stripeApi };
const OUTSIDE_PLAN: Use = { ...FIRST_USE, place: PLACES.unknownApi };
const BASE_PLAN = [FIRST_USE, FREESTYLE_SITE, GITHUB_SITE];
const TASK_STEPS: Use[] = [
  { ...FIRST_USE, place: PLACES.listVms },
  FREESTYLE_SITE,
  GITHUB_SITE,
  { ...FREESTYLE_SITE, place: { ...PLACES.freestyleApi, url: `${PLACES.freestyleApi.url}?state=running` } },
  { ...GITHUB_SITE, place: { kind: "request", method: "GET", url: "https://github.example.com/user/orgs" } },
  FIRST_USE,
  { ...FREESTYLE_SITE, place: { ...PLACES.freestyleApi, url: `${PLACES.freestyleApi.url}?state=idle` } },
  { ...GITHUB_SITE, place: { kind: "request", method: "GET", url: "https://github.example.com/user/repos?sort=updated" } },
];

const YOU = { layer: "member", name: "You" } as const;
type PlanPolicy = "open" | "balanced";
type PlanRow = { use: Use; outcome: Outcome; checked: boolean };
type Run = { chat: Chat; member: Member; receipts: UseReceiptProps[] };

function TaskPlanCard({ rows, onToggle, onAllow, onDeny }: {
  rows: PlanRow[];
  onToggle: (index: number, checked: boolean) => void;
  onAllow: () => void;
  onDeny: () => void;
}) {
  const count = new Set(rows.flatMap(({ use }) => use.secrets.map(({ id }) => id))).size;
  const title = `Use ${count} private values for this task?`;
  const unlockedCount = rows.filter(({ outcome }) => outcome.offers.some(({ scope, available }) => scope === "chat" && available)).length;
  const checkedCount = rows.filter(({ checked }) => checked).length;
  const allowLabel = checkedCount === unlockedCount ? "Allow for this task" : "Allow selected";

  return (
    <section
      aria-label={title}
      className="overflow-hidden border-b border-dls-border focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onDeny();
        } else if (
          event.key === "Enter"
          && checkedCount > 0
          && event.target instanceof HTMLElement
          && !event.target.closest('button, a[href], input, textarea, select, label, [role="checkbox"], [role="button"]')
        ) {
          event.preventDefault();
          event.stopPropagation();
          onAllow();
        }
      }}
    >
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border border-dls-border bg-dls-hover text-dls-secondary">
            <SquareTerminal size={16} strokeWidth={1.9} aria-hidden="true" />
          </div>
          <div className="@container min-w-0 flex-1 text-xs leading-5 text-dls-secondary">
            <h3 className="text-sm font-medium leading-5 text-dls-text">{title}</h3>
            <ul className="mt-1.5 divide-y divide-dls-border">
              {rows.map(({ use, outcome, checked }, index) => {
                const secret = use.secrets[0];
                const chatOffer = outcome.offers.find(({ scope }) => scope === "chat");
                const locked = !chatOffer?.available;
                const place = use.place.kind === "program" ? "Commands in this chat" : placeName(use.place);
                const detail = locked
                  ? (outcome.result === "blocked" ? outcome.summary : chatOffer?.lockedReason)
                  : !checked ? "Will ask when reached." : undefined;
                const detailId = `task-plan-row-${index}-detail`;
                return (
                  <li key={`${secret.id}-${place}`}>
                    <label
                      className={cn(
                        "-mx-1.5 flex items-start gap-2.5 rounded-md px-1.5 py-2 transition-colors duration-150 ease-out",
                        locked ? "cursor-not-allowed text-muted-foreground" : "cursor-pointer hover:bg-muted/50",
                      )}
                    >
                      <Checkbox
                        className="mt-0.5"
                        aria-label={`${secret.name} for ${place}`}
                        aria-describedby={detail ? detailId : undefined}
                        checked={checked}
                        disabled={locked}
                        onCheckedChange={(next) => onToggle(index, next)}
                      />
                      <div className="grid min-w-0 flex-1 gap-x-3 gap-y-0.5 wrap-anywhere @lg:grid-cols-[1.2fr_1fr_1.2fr]">
                        <code className={cn("font-mono", !locked && checked ? "text-dls-text" : "text-muted-foreground")}>{secret.name}</code>
                        <span className={cn(locked && "text-muted-foreground")}>{sourceLabel(secret)}</span>
                        {use.place.kind === "program"
                          ? <span className={cn(locked && "text-muted-foreground")}>{place}</span>
                          : <code className={cn("font-mono", locked && "text-muted-foreground")}>{place}</code>}
                        {detail ? (
                          <span id={detailId} className="col-span-full flex items-center gap-1.5 text-muted-foreground">
                            {locked ? <Lock size={12} strokeWidth={1.5} aria-hidden="true" className="shrink-0" /> : null}
                            <span>{detail}</span>
                          </span>
                        ) : null}
                      </div>
                    </label>
                  </li>
                );
              })}
            </ul>
            <p className="mt-1.5 flex items-start gap-1.5">
              <EyeOff size={14} strokeWidth={1.5} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>The model never sees these values.</span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" className="text-dls-secondary" onClick={onDeny}>
            Don't allow <kbd className="font-mono text-xs opacity-70" aria-hidden="true">esc</kbd>
          </Button>
          <Button type="button" size="sm" onClick={onAllow} disabled={checkedCount === 0}>
            {allowLabel} <kbd className="font-mono text-xs opacity-70" aria-hidden="true">⏎</kbd>
          </Button>
        </div>
      </div>
    </section>
  );
}

function TaskPlanCase() {
  const [policyName, setPolicyName] = useState<PlanPolicy>("open");
  const [unticked, setUnticked] = useState<number[]>([]);
  const [run, setRun] = useState<Run | "denied" | null>(null);
  const balanced = policyName === "balanced";
  const policy = POLICIES[policyName];
  const plan = balanced ? [...BASE_PLAN, STRIPE_SITE] : BASE_PLAN;
  const steps = balanced ? [...TASK_STEPS, STRIPE_SITE, OUTSIDE_PLAN] : [...TASK_STEPS, OUTSIDE_PLAN];
  const rows = plan.map((use, index) => {
    const outcome = resolve({ policy, member: MEMBERS.maya, chat: CHAT, use });
    const checked = !unticked.includes(index) && outcome.offers.some(({ scope, available }) => scope === "chat" && available);
    return { use, outcome, checked };
  });
  const timerRef = useRef<number | null>(null);
  const activeRun = run === "denied" ? null : run;
  const use = activeRun ? steps[activeRun.receipts.length] : undefined;
  const outcome = activeRun && use ? resolve({ policy, member: activeRun.member, chat: activeRun.chat, use }) : null;

  function clearTimer() {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function advanceAuto(nextRun: Run, activeSteps: Use[], activePolicy: typeof policy) {
    clearTimer();
    const stepUse = activeSteps[nextRun.receipts.length];
    if (!stepUse) return;
    const { result, by } = resolve({ policy: activePolicy, member: nextRun.member, chat: nextRun.chat, use: stepUse });
    if (result === "ask") return;
    const receipt: UseReceiptProps = { use: stepUse, by, state: result === "blocked" ? "blocked" : "used", time: result === "auto" ? "1s" : undefined };
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      const updated: Run = { ...nextRun, receipts: [...nextRun.receipts, receipt] };
      setRun(updated);
      advanceAuto(updated, activeSteps, activePolicy);
    }, 180);
  }

  function reset() {
    clearTimer();
    setUnticked([]);
    setRun(null);
  }

  function allowTask() {
    const grants = rows.flatMap(({ checked, use }) => checked ? grantFor(use, "chat", CHAT) : []);
    const nextRun: Run = { chat: { ...CHAT, grants: [...CHAT.grants, ...grants] }, member: MEMBERS.maya, receipts: [] };
    setRun(nextRun);
    advanceAuto(nextRun, steps, policy);
  }

  function answerStep(answer: OfferScope | "deny") {
    if (!activeRun || !use || outcome?.result !== "ask") return;
    if (answer !== "deny" && !outcome.offers.some(({ scope, available }) => scope === answer && available)) return;
    const grants = answer === "deny" ? [] : grantFor(use, answer, activeRun.chat);
    const receipt: UseReceiptProps = answer === "deny"
      ? { use, by: YOU, state: "declined" }
      : { use, by: YOU, state: "approved", scope: answer, time: "1s" };
    const nextRun: Run = {
      member: { ...activeRun.member, grants: [...activeRun.member.grants, ...grants.filter(({ scope }) => scope === "workspace")] },
      chat: { ...activeRun.chat, grants: [...activeRun.chat.grants, ...grants.filter(({ scope }) => scope === "chat")] },
      receipts: [...activeRun.receipts, receipt],
    };
    setRun(nextRun);
    advanceAuto(nextRun, steps, policy);
  }

  const stepNotice = use === OUTSIDE_PLAN
    ? { tone: "warning" as const, text: "Not part of what you approved for this task." }
    : use && use !== STRIPE_SITE
      ? { tone: "neutral" as const, text: "You left this out of the task plan, so it asks here." }
      : undefined;

  const dock = run === null ? (
    <TaskPlanCard
      rows={rows}
      onToggle={(index, checked) => setUnticked((current) => checked ? current.filter((item) => item !== index) : [...current, index])}
      onAllow={allowTask}
      onDeny={() => setRun("denied")}
    />
  ) : use && outcome?.result === "ask" ? (
    <SecretUseCard
      key={activeRun?.receipts.length}
      use={use}
      outcome={outcome}
      onAnswer={answerStep}
      notice={stepNotice}
    />
  ) : null;

  const stageHint = run === null
    ? MEMBERS.maya.name
    : run === "denied" ? "Declined"
      : !use ? "Task complete"
        : outcome?.result === "auto" ? "Running approved steps"
          : use === OUTSIDE_PLAN ? "Paused — outside task plan"
            : "Paused — asks separately";

  return (
    <div className="flex w-full max-w-[760px] flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PolicyTabs value={policyName} only={["open", "balanced"]} onChange={(value) => {
          if (value !== "open" && value !== "balanced") return;
          setPolicyName(value);
          reset();
        }} />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" disabled={run === null && unticked.length === 0} onClick={reset}>
          Reset
        </Button>
      </div>
      <Stage label="Proposed" hint={stageHint}>
        <ChatFrame dock={dock} working={outcome?.result === "auto"}>
          <UserTurn>Review my Freestyle VMs and match them to their GitHub projects.{balanced ? " Include our Stripe balance too." : ""}</UserTurn>
          {run === null ? <AgentTurn>I’ll check the VMs and look up their projects.{balanced ? " I’ll check the balance separately." : ""}</AgentTurn> : null}
          {run === "denied" ? <AgentTurn>I stopped before using any private values.</AgentTurn> : null}
          {activeRun ? (
            <AgentTurn>
              <div className="flex flex-col gap-0.5" aria-live="polite">
                {activeRun.receipts.map((receipt, index) => <UseReceipt key={index} {...receipt} />)}
              </div>
              {!use ? (
                <p className="mt-3">
                  {activeRun.receipts.some(({ state }) => state === "declined" || state === "blocked")
                    ? "I finished the approved steps and skipped the ones that weren’t allowed."
                    : "I finished the task."}
                </p>
              ) : null}
            </AgentTurn>
          ) : null}
        </ChatFrame>
      </Stage>
      <Notes items={[
        "Approve the planned keys and places once, then let the agent run those steps without interrupting you.",
        "Untick any row to be asked when that step is reached; any destination outside the plan still asks.",
        "Rules set by your organization stay locked in the plan and still ask every time.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-task-plan",
  group: "In chat",
  title: "One approval for a whole task",
  summary: "Before a multi-step task, the agent lists the keys and places it needs; you answer once and anything outside still asks.",
  built: true,
  Component: TaskPlanCase,
});
