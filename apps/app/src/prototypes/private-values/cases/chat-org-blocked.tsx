import { Clock } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Notes, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, UserTurn } from "../kit/chat-frame";
import { UseReceipt } from "../kit/use-receipt";
import { WhyStack } from "../kit/why-stack";
import { CHAT, FIRST_USE, MEMBERS, POLICIES, SECRETS, resolve } from "../model";

const outcome = resolve({ policy: POLICIES.trusting, member: MEMBERS.sam, chat: CHAT, use: FIRST_USE });
const task = "Summarize my Freestyle VMs.";
const frameClass = "[&>[role=region]>div]:md:px-4";
type Scene = "blocked" | "offline";

function ChatOrgBlocked() {
  const [scene, setScene] = useState<Scene>("blocked");
  const [requested, setRequested] = useState(false);
  const isBlocked = outcome.result === "blocked";
  const reason = `${outcome.by.name} blocks giving private values to programs.`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <StateTabs
            label="State"
            value={scene}
            onChange={setScene}
            options={[{ value: "blocked", label: "Blocked" }, { value: "offline", label: "Offline" }]}
          />
          <span className="text-xs text-muted-foreground">{MEMBERS.sam.name}, {outcome.by.name}</span>
        </div>
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => {
          setScene("blocked");
          setRequested(false);
        }}>
          Reset
        </Button>
      </div>
      <Compare
        todayHint="Agent reply only"
        proposedHint={scene === "offline" ? "Rules couldn’t be verified" : requested ? "Access requested today" : `Blocked by ${outcome.by.name}`}
        today={(
          <ChatFrame height={340} className={frameClass}>
            <UserTurn>{task}</UserTurn>
            {scene === "offline" ? (
              <AgentTurn>I couldn’t summarize your VMs because your organization’s rules couldn’t be checked.</AgentTurn>
            ) : isBlocked && (
              <AgentTurn>I couldn’t summarize your VMs. {reason}</AgentTurn>
            )}
          </ChatFrame>
        )}
        proposed={(
          <ChatFrame height={340} className={frameClass}>
            <UserTurn>{task}</UserTurn>
            {scene === "offline" ? (
              <AgentTurn>
                <div className="flex min-h-6.5 min-w-0 items-center gap-2 text-sm text-muted-foreground">
                  <span className="inline-flex size-4 shrink-0 items-center justify-center">
                    <Clock aria-hidden="true" className="size-3.5" strokeWidth={1.5} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <code className="font-mono">{SECRETS.freestyle.name}</code> was not used
                  </span>
                  <Button type="button" variant="ghost" size="xs" className="shrink-0 text-muted-foreground" onClick={() => setScene("blocked")}>
                    Try again
                  </Button>
                </div>
                <p className="pl-6 text-xs text-muted-foreground">
                  Couldn’t check your organization’s rules. Last checked 12 min ago.
                </p>
              </AgentTurn>
            ) : isBlocked && (
              <AgentTurn>
                <div className="[&_[data-state=blocked]>span:nth-child(2)>span:first-child]:whitespace-normal [&_[data-state=blocked]>span:nth-child(2)>span:last-child]:hidden">
                  <UseReceipt
                    use={FIRST_USE}
                    state="blocked"
                    by={outcome.by}
                    time={requested ? "Requested today" : undefined}
                    action={{ label: requested ? "Undo" : "Request access", onClick: () => setRequested(!requested) }}
                  />
                </div>
                <p className="pl-6 text-xs text-muted-foreground">{reason}</p>
                <div className="mt-1 pl-4">
                  <WhyStack trace={outcome.trace} variant="popover" triggerLabel="Why is this blocked?" />
                </div>
                <span role="status" className="sr-only">
                  {requested ? "Requested today" : ""}
                </span>
              </AgentTurn>
            )}
          </ChatFrame>
        )}
      />
      <Notes items={[
        "Today, only the agent’s reply tells you that a rule blocked the key.",
        "Blocked is shown in neutral ink with a lock naming who decided, plus Request access and Undo in place.",
        "If organization rules can’t be checked, the key stays unused until they are verified.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-org-blocked",
  group: "Organization rules in chat",
  title: "Blocked by the organization",
  summary: "A rule refuses the use before the person is asked.",
  built: true,
  Component: ChatOrgBlocked,
});
