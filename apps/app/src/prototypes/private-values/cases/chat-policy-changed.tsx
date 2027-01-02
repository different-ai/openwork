import { useState } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Notes, Stage, StateTabs } from "../kit/case-layout";
import { ChatFrame, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { UseReceipt } from "../kit/use-receipt";
import { WhyStack } from "../kit/why-stack";
import {
  CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS, TEAMS, grantFor, resolve,
  type LayerRef, type OfferScope, type OrgPolicy, type Secret, type Use,
} from "../model";

const member = MEMBERS.priya;
const productionKey: Secret = {
  ...SECRETS.freestyle,
  id: `${SECRETS.freestyle.id}-prod`,
  source: {
    ...SECRETS.freestyle.source,
    command: SECRETS.freestyle.source.command.map((arg) => arg === "dev" ? "prod" : arg),
  },
  note: "production",
};
const originalPolicy: OrgPolicy = {
  ...POLICIES.balanced,
  everyone: [
    ...POLICIES.balanced.everyone,
    { id: "prod-freestyle-source", secret: productionKey.id, place: "*", dial: "ask_every_time", locked: true },
  ],
};
const tightenedPolicy: OrgPolicy = {
  ...originalPolicy,
  teams: originalPolicy.teams.map((team) => team.id === TEAMS.finance
    ? { ...team, rules: [{ id: "finance-ask", secret: SECRETS.freestyle.id, place: "programs", dial: "ask_every_time", locked: true }] }
    : team),
};
const loosenedPolicy: OrgPolicy = {
  ...originalPolicy,
  teams: originalPolicy.teams.map((team) => team.id === TEAMS.engineering
    ? (POLICIES.trusting.teams.find(({ id }) => id === team.id) ?? team)
    : team),
};

const approvedChat = { ...CHAT, grants: grantFor(FIRST_USE, "chat", CHAT) };
const nextUse: Use = { ...FIRST_USE, place: PLACES.stopIdle };
const pastUses = [
  { use: FIRST_USE, time: "6 min ago" },
  { use: { ...FIRST_USE, place: PLACES.listVms }, time: "4 min ago" },
].map((entry) => ({
  ...entry,
  outcome: resolve({ policy: originalPolicy, member, chat: approvedChat, use: entry.use }),
}));

const scenarios = {
  tightened: { label: "Tighten rule", hint: "Finance tightened a rule", policy: tightenedPolicy, chat: approvedChat, use: nextUse },
  loosened: { label: "Loosen rule", hint: "Engineering allowed dev keys", policy: loosenedPolicy, chat: approvedChat, use: nextUse },
  source: { label: "Change source", hint: "Source changed to prod", policy: originalPolicy, chat: approvedChat, use: { ...nextUse, secrets: [productionKey] } },
  removed: { label: "Remove approval", hint: "Approval removed in Settings", policy: originalPolicy, chat: CHAT, use: nextUse },
};
type Scenario = keyof typeof scenarios;
type Answer = OfferScope | "deny";
const scenarioOrder = ["tightened", "loosened", "source", "removed"] as const;
const scenarioOptions = scenarioOrder.map((value) => ({ value, label: scenarios[value].label }));
const you: LayerRef = { layer: "member", name: "You" };

function PolicyChanged() {
  const [scenario, setScenario] = useState<Scenario>("tightened");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const { hint, policy, chat, use } = scenarios[scenario];
  const outcome = resolve({ policy, member, chat, use });
  const notice = scenario === "tightened"
    ? { tone: "neutral" as const, text: `${outcome.by.name} changed a rule 3 min ago. Your approval for this chat ended.` }
    : scenario === "source"
      ? { tone: "warning" as const, text: <>This reads <code className="font-mono">{productionKey.name}</code> from prod. You approved dev.</> }
      : scenario === "removed"
        ? { tone: "neutral" as const, text: "You stopped allowing this 1 min ago." }
        : undefined;

  function handleAnswer(choice: Answer) {
    if (outcome.result !== "ask") return;
    if (choice !== "deny" && !outcome.offers.some((offer) => offer.scope === choice && offer.available)) return;
    setAnswer(choice);
  }

  function handleReset() {
    if (answer !== null) {
      setAnswer(null);
      return;
    }
    setScenario("tightened");
  }

  return (
    <div className="flex w-full max-w-[760px] flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StateTabs label="Change mid-chat" value={scenario} options={scenarioOptions} onChange={(next) => { setScenario(next); setAnswer(null); }} />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" disabled={answer === null && scenario === "tightened"} onClick={handleReset}>Reset</Button>
      </div>
      <Stage label="Priya’s chat" hint={hint}>
        <ChatFrame dock={outcome.result === "ask" && answer === null
          ? <SecretUseCard key={scenario} use={use} outcome={outcome} notice={notice} onAnswer={handleAnswer} />
          : null}
        >
          <UserTurn>Summarize my Freestyle VMs and stop the ones idle for more than a week.</UserTurn>
          {pastUses.map(({ use: pastUse, outcome: pastOutcome, time }) => pastOutcome.result === "auto" && (
            <UseReceipt key={time} use={pastUse} state="used" by={pastOutcome.by} time={time} />
          ))}
          <div aria-live="polite" className="space-y-1">
            {scenario === "loosened" && outcome.result === "auto" ? (
              <p className="my-3 border-t border-border pt-3 pl-6 text-xs text-muted-foreground">
                {outcome.by.name} now allows <code className="font-mono">{SECRETS.freestyle.name}</code> without asking.
              </p>
            ) : null}
            {outcome.result === "auto" ? (
              <>
                <UseReceipt use={use} state="used" by={outcome.by} time="Just now" />
                <div className="pt-1 pl-4">
                  <WhyStack trace={outcome.trace} variant="popover" triggerLabel="Why wasn’t I asked?" />
                </div>
              </>
            ) : null}
            {outcome.result === "blocked" ? <UseReceipt use={use} state="blocked" by={outcome.by} /> : null}
            {outcome.result === "ask" && answer !== null ? (
              <UseReceipt use={use} state={answer === "deny" ? "declined" : "approved"} by={you} scope={answer === "deny" ? undefined : answer} time="Just now" />
            ) : null}
          </div>
        </ChatFrame>
      </Stage>
      <Notes items={[
        "Past uses keep the receipt of who allowed them at the time.",
        "When an approval ends, the next prompt says why in one line.",
        "When a team allows a key without asking, the next use still leaves a receipt.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-policy-changed",
  group: "Organization rules in chat",
  title: "A rule changed mid-chat",
  summary: "An approval ends because an admin changed a rule or a value was rotated.",
  built: true,
  Component: PolicyChanged,
});
