import { useState } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Notes, Stage } from "../kit/case-layout";
import { AgentTurn, ChatFrame, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { UseReceipt } from "../kit/use-receipt";
import { WhyStack } from "../kit/why-stack";
import {
  CHAT, FIRST_USE, MEMBERS, POLICIES, grantFor, resolve,
  type Member, type OfferScope, type OrgPolicy, type Outcome, type TraceStep,
} from "../model";

type Answer = OfferScope | "deny";
type Situation = { label: string; hint: string; member: Member; policy: OrgPolicy };

const situations: Situation[] = [
  { label: "1. Chat decides", hint: "Maya, Engineering (no organization rules)", member: MEMBERS.maya, policy: POLICIES.open },
  { label: "2. Team allows in advance", hint: "Maya, Engineering", member: MEMBERS.maya, policy: POLICIES.trusting },
  { label: "3. Strictest team wins", hint: "Priya, Engineering and Finance", member: MEMBERS.priya, policy: POLICIES.trusting },
  { label: "4. Locked organization rule overrides team", hint: "Maya, Engineering", member: MEMBERS.maya, policy: POLICIES.locked },
];

const you = { layer: "member", name: "You" } as const;

function fourLayers(outcome: Outcome, { policy, member }: Situation, pending: boolean): TraceStep[] {
  const selectedTeam = outcome.trace.find(({ layer }) => layer.layer === "team");
  const otherApproval = policy.teams.find((team) => {
    if (!member.teamIds.includes(team.id) || team.name === selectedTeam?.layer.name) return false;
    const alone = resolve({
      policy: { ...policy, everyone: [], teams: [team] }, member, chat: CHAT, use: FIRST_USE,
    });
    return alone.result === "auto" && alone.by.layer === "team";
  });

  const fallbackTeamName = otherApproval?.name
    ?? policy.teams.find((team) => member.teamIds.includes(team.id))?.name
    ?? "Team";

  const team: TraceStep = selectedTeam
    ? {
        ...selectedTeam,
        text: otherApproval
          ? `${selectedTeam.text} Stricter than ${otherApproval.name} (Allow without asking).`
          : selectedTeam.text,
      }
    : {
        layer: { layer: "team", name: fallbackTeamName },
        effect: "passes",
        text: otherApproval
          ? `Would allow it, but Everyone at ${policy.name} is locked.`
          : "No team rule applies.",
      };

  let chat = outcome.trace.find(({ layer }) => layer.layer === "chat");
  if (chat?.decisive && pending) {
    chat = { ...chat, text: "First use here. Your choice decides." };
  }
  return [
    ...outcome.trace.filter(({ layer }) => layer.layer === "org"),
    team,
    ...outcome.trace.filter(({ layer }) => layer.layer === "member"),
    chat ?? { layer: { layer: "chat", name: "This chat" }, effect: "passes", text: "No decision needed here." },
  ];
}

function SituationView({ situation }: { situation: Situation }) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const { policy, member, label, hint } = situation;
  const input = { policy, member, chat: CHAT, use: FIRST_USE };
  const initial = resolve(input);
  const outcome = answer === "chat"
    ? resolve({ ...input, chat: { ...CHAT, grants: grantFor(FIRST_USE, "chat", CHAT) } })
    : answer === "workspace"
      ? resolve({ ...input, member: { ...member, grants: grantFor(FIRST_USE, "workspace", CHAT) } })
      : initial;
  const pending = initial.result === "ask" && answer === null;
  const trace = fourLayers(outcome, situation, pending);
  const receiptState = answer === "deny" ? "declined" : answer ? "approved" : outcome.result === "blocked" ? "blocked" : "used";
  const showReceiptWhy = !pending && initial.result !== "ask";

  return (
    <div className="py-6 first:pt-0 last:pb-0">
      <Stage label={label} hint={hint}>
        <div className="grid min-w-0 items-start gap-x-8 gap-y-4 min-[1040px]:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
          <ChatFrame
            className="mx-0 max-w-none"
            height={initial.result === "ask" ? 448 : 264}
            dock={pending ? <SecretUseCard use={FIRST_USE} outcome={{ ...outcome, trace }} onAnswer={setAnswer} /> : null}
          >
            <UserTurn>Summarize my Freestyle virtual machines.</UserTurn>
            <AgentTurn>
              {pending ? "I wrote a script to summarize them." : (
                <div className="space-y-1">
                  <UseReceipt
                    use={FIRST_USE}
                    state={receiptState}
                    by={answer === "deny" || answer === "once" ? you : outcome.by}
                    scope={answer === "deny" || answer === null ? undefined : answer}
                    time={receiptState === "used" || receiptState === "approved" ? "2s" : undefined}
                  />
                  {showReceiptWhy ? (
                    <div className="pl-4">
                      <WhyStack
                        variant="popover"
                        trace={trace}
                        triggerLabel={outcome.result === "blocked" ? "Why was this blocked?" : "Why wasn't I asked?"}
                      />
                    </div>
                  ) : null}
                </div>
              )}
            </AgentTurn>
          </ChatFrame>
          <div className="min-w-0 pt-1" aria-live="polite">
            {(answer === "once" || answer === "deny") ? (
              <p className="mb-2.5 pl-6 text-xs font-medium text-muted-foreground">Why it asked</p>
            ) : null}
            <WhyStack variant="inline" trace={trace} />
          </div>
        </div>
      </Stage>
    </div>
  );
}

function ChatWhyAsked() {
  const [replay, setReplay] = useState(0);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Order, outside in: Organization, Team, You, This chat</p>
        <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setReplay((previous) => previous + 1)}>
          Reset
        </Button>
      </div>
      <div className="divide-y divide-border" key={replay}>
        {situations.map((situation) => <SituationView key={situation.label} situation={situation} />)}
      </div>
      <Notes items={[
        "Every ask, automatic use, and block names the layer that decided.",
        "Outer layers set the bounds: a locked organization rule overrides teams, and the strictest team wins.",
        "Each trace names who can change the rule.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-why-asked",
  group: "In chat",
  title: "Why am I asked?",
  summary: "The card and every receipt can show which layer decided, in order.",
  built: true,
  Component: ChatWhyAsked,
});
