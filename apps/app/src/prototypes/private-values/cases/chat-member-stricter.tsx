import { useId, useState } from "react";
import { Lock } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

import { defineCase } from "../case";
import { Notes, Stage, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { UseReceipt } from "../kit/use-receipt";
import { WhyStack } from "../kit/why-stack";
import {
  CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS, TEAMS,
  grantFor, orgBound, resolve, type Member, type OfferScope, type OrgPolicy, type Use,
} from "../model";

const LOCKED_TRUSTING: OrgPolicy = {
  ...POLICIES.trusting,
  teams: POLICIES.trusting.teams.map((team) => team.id === TEAMS.engineering
    ? { ...team, rules: team.rules.map((rule) => rule.dial === "pre_approved" ? { ...rule, locked: true } : rule) }
    : team),
};

const DAYTONA_USE: Use = { secrets: [SECRETS.daytona], place: PLACES.listVms };
type Scene = "default" | "locked";
type Answer = OfferScope | "deny";

function ChatMemberStricter() {
  const [scene, setScene] = useState<Scene>("default");
  const [askAnyway, setAskAnyway] = useState(true);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const preferenceId = useId();
  const reasonId = useId();
  const policy = scene === "locked" ? LOCKED_TRUSTING : POLICIES.trusting;
  const member: Member = {
    ...MEMBERS.maya,
    askAnyway: askAnyway ? [SECRETS.freestyle.id] : [],
    grants: answer === "workspace" ? grantFor(FIRST_USE, "workspace", CHAT) : MEMBERS.maya.grants,
  };
  const chat = { ...CHAT, grants: answer === "chat" ? grantFor(FIRST_USE, "chat", CHAT) : CHAT.grants };
  const bound = orgBound(policy, member, FIRST_USE);
  const preferenceLocked = bound.dial === "pre_approved" && bound.locked;
  const freestyle = resolve({ policy, member, chat, use: FIRST_USE });
  const daytona = resolve({ policy, member, chat, use: DAYTONA_USE });
  const pending = freestyle.result === "ask" && answer === null;

  function resetScene() {
    setAskAnyway(true);
    setAnswer(null);
  }

  function resetAll() {
    setScene("default");
    resetScene();
  }

  return (
    <div className="flex w-full max-w-[760px] flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StateTabs<Scene>
          label="Team rule"
          value={scene}
          onChange={(next) => { setScene(next); resetScene(); }}
          options={[{ value: "default", label: "Member can choose" }, { value: "locked", label: `Locked by ${bound.by.name}` }]}
        />
        <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={resetAll}>Reset</Button>
      </div>

      <Stage label="Maya’s chat" hint={`${MEMBERS.maya.name}, ${bound.by.name}`}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-1 pb-3 text-sm">
          <div className="flex min-w-0 flex-col gap-1">
            <span id={preferenceId}>Ask me before using <code className="font-mono wrap-anywhere">{SECRETS.freestyle.name}</code></span>
            {preferenceLocked ? (
              <span id={reasonId} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Lock aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.5} />
                {bound.by.name} locked this rule
              </span>
            ) : null}
          </div>
          <Switch
            size="sm"
            aria-labelledby={preferenceId}
            aria-describedby={preferenceLocked ? reasonId : undefined}
            checked={askAnyway && !preferenceLocked}
            disabled={preferenceLocked}
            onCheckedChange={(checked) => { setAskAnyway(checked); setAnswer(null); }}
          />
        </div>
        <ChatFrame
          height={500}
          dock={pending ? (
            <SecretUseCard use={FIRST_USE} outcome={freestyle} onAnswer={setAnswer} notice={{ tone: "neutral", text: freestyle.summary }} />
          ) : undefined}
        >
          <UserTurn>List my Daytona machines and summarize my Freestyle machines.</UserTurn>
          <AgentTurn>
            <div aria-live="polite" className="space-y-1">
              {daytona.result === "auto" ? <UseReceipt use={DAYTONA_USE} state="used" by={daytona.by} time="1s" /> : null}
              {freestyle.result === "auto" ? (
                <>
                  <UseReceipt use={FIRST_USE} state="used" by={freestyle.by} time="2s" />
                  <div className="pt-1 pl-4">
                    <WhyStack trace={freestyle.trace} variant="popover" triggerLabel="Why wasn’t I asked?" />
                  </div>
                </>
              ) : null}
              {freestyle.result === "blocked" ? <UseReceipt use={FIRST_USE} state="blocked" by={freestyle.by} /> : null}
              {pending ? <UseReceipt use={FIRST_USE} state="waiting" by={freestyle.by} /> : null}
              {freestyle.result === "ask" && answer !== null ? (
                <UseReceipt use={FIRST_USE} state={answer === "deny" ? "declined" : "approved"} by={freestyle.by} scope={answer === "deny" ? undefined : answer} />
              ) : null}
            </div>
          </AgentTurn>
        </ChatFrame>
      </Stage>

      <Notes items={[
        "You can choose to be asked about one key without changing what runs automatically for others.",
        "When you choose to be asked, Why am I asked? marks You as the deciding layer.",
        "Only a locked team rule can turn off that choice, and the lock names who set it.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-member-stricter",
  group: "Organization rules in chat",
  title: "The person is stricter than their team",
  summary: "Engineering allows dev keys to run without asking. One member chooses to be asked for one of them.",
  built: true,
  Component: ChatMemberStricter,
});
