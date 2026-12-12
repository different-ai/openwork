import { useState } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Notes, Stage, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { UseReceipt } from "../kit/use-receipt";
import { WhyStack } from "../kit/why-stack";
import { CHAT, FIRST_USE, MEMBER_DIAL_LABEL, MEMBERS, POLICIES, grantFor, resolve, type Chat, type OfferScope } from "../model";

type Policy = "balanced" | "open";
type Scene = "first" | "next";
type Answer = OfferScope | "deny";

const chats: Record<Scene, Chat> = {
  first: CHAT,
  next: { id: `${CHAT.id}-next`, grants: [] },
};
const priya = MEMBERS.priya;
const you = { layer: "member", name: "You" } as const;

function ChatOrgCeiling() {
  const [policy, setPolicy] = useState<Policy>("balanced");
  const [scene, setScene] = useState<Scene>("first");
  const [answers, setAnswers] = useState<Partial<Record<Scene, Answer>>>({});

  const answer = answers[scene];
  const chat = {
    ...chats[scene],
    grants: answer === "chat" ? grantFor(FIRST_USE, "chat", chats[scene]) : chats[scene].grants,
  };
  const member = Object.values(answers).includes("workspace")
    ? { ...priya, grants: grantFor(FIRST_USE, "workspace", CHAT) }
    : priya;
  const outcome = resolve({ policy: POLICIES[policy], member, chat, use: FIRST_USE });
  const pending = answer === undefined && outcome.result === "ask";

  function resetChats() {
    setScene("first");
    setAnswers({});
  }

  function resetAll() {
    setPolicy("balanced");
    resetChats();
  }

  function handleAnswer(choice: Answer) {
    if (!pending || (choice !== "deny" && !outcome.offers.some((offer) => offer.scope === choice && offer.available))) return;
    setAnswers((previous) => ({ ...previous, [scene]: choice }));
  }

  return (
    <div className="flex w-full max-w-[760px] flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <StateTabs<Policy>
            label="Organization rule"
            value={policy}
            options={[{ value: "balanced", label: "One chat at most" }, { value: "open", label: "No limit" }]}
            onChange={(next) => {
              if (next === policy) return;
              setPolicy(next);
              resetChats();
            }}
          />
          <StateTabs<Scene>
            label="Chat"
            value={scene}
            options={[{ value: "first", label: "First chat" }, { value: "next", label: "Next chat" }]}
            onChange={setScene}
          />
        </div>
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={resetAll}>Reset</Button>
      </div>
      <Stage label={scene === "first" ? "First chat" : "Next chat"} hint={`${priya.name}: ${MEMBER_DIAL_LABEL[priya.dial]}`}>
        <ChatFrame
          dock={pending ? <SecretUseCard key={`${policy}-${scene}`} use={FIRST_USE} outcome={outcome} onAnswer={handleAnswer} /> : undefined}
        >
          <UserTurn>Summarize my Freestyle VMs</UserTurn>
          <AgentTurn>I wrote a script to summarize your Freestyle VMs.</AgentTurn>
          <div aria-live="polite" className="space-y-2">
            {answer === "deny" ? <UseReceipt use={FIRST_USE} state="declined" by={you} />
              : answer ? <UseReceipt use={FIRST_USE} state="approved" by={you} scope={answer} />
              : outcome.result === "auto" ? (
                <>
                  <UseReceipt use={FIRST_USE} state="used" by={outcome.by} />
                  <div className="pl-4">
                    <WhyStack trace={outcome.trace} variant="popover" triggerLabel="Why wasn’t I asked?" />
                  </div>
                </>
              )
              : outcome.result === "blocked" ? <UseReceipt use={FIRST_USE} state="blocked" by={outcome.by} />
              : null}
            {scene === "first" && answer && answer !== "deny" ? (
              <div className="pl-6">
                <Button type="button" variant="outline" size="xs" onClick={() => setScene("next")}>
                  Open next chat
                </Button>
              </div>
            ) : null}
          </div>
        </ChatFrame>
      </Stage>
      <Notes items={[
        "The organization caps how long an approval can last. Inside that cap, your own setting picks the primary button.",
        "Always allow stays visible under More choices, locked with Everyone at Acme.",
        "An approval for one chat doesn’t carry over. The same key asks again in the next chat.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-org-ceiling",
  group: "Organization rules in chat",
  title: "Approvals capped at one chat",
  summary: "The organization lets members approve for a chat but not remember it.",
  built: true,
  Component: ChatOrgCeiling,
});
