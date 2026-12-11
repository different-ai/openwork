import { useState, type KeyboardEvent, type MouseEvent } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Notes, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import { CHAT, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, host, resolve, type OfferScope } from "../model";

const USE = { secrets: [SECRETS.payroll], place: PLACES.payrollPage };
const SITE = host(PLACES.payrollPage.url);
const YOU = { layer: "member", name: "You" } as const;
const FRAME_CLASS = "[&>[role=region]]:flex-col [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:flex-wrap [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:max-w-full [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:whitespace-normal [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:wrap-anywhere";
const SCENARIOS = {
  open: { policy: POLICIES.open, member: MEMBERS.maya },
  finance: { policy: POLICIES.trusting, member: MEMBERS.omar },
};
type Scenario = keyof typeof SCENARIOS;
type Answer = OfferScope | "deny";

function SignInContext() {
  return (
    <>
      <UserTurn>Fill in my payroll sign-in.</UserTurn>
      <Step icon="globe" label={<>Opened <code className="font-mono">{SITE}</code></>} />
      <AgentTurn>I need your payroll password to fill the sign-in field.</AgentTurn>
    </>
  );
}

function TodaySignIn({ allowForChat }: { allowForChat: boolean }) {
  const [first, setFirst] = useState<Exclude<Answer, "workspace"> | null>(null);
  const [again, setAgain] = useState(false);
  const [second, setSecond] = useState<Exclude<Answer, "workspace"> | null>(null);
  const request = allowForChat ? TODAY.fillPage : { ...TODAY.fillPage, standing: false as const };
  const pending = first === null || (again && first !== "chat" && second === null);

  function answerLocally(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button[data-testid]");
    const id = button?.dataset.testid;
    const choice = id === "session-computer-credential-allow" ? "once"
      : id === "session-computer-credential-always" ? "chat"
      : id === "session-computer-credential-dismiss" ? "deny" : null;
    if (!choice || button?.disabled) return;
    event.preventDefault();
    event.stopPropagation();
    (again ? setSecond : setFirst)(choice);
  }

  function handlePasteEnter(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.dataset.testid !== "session-computer-credential-paste") return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.querySelector<HTMLButtonElement>('[data-testid="session-computer-credential-allow"]')?.click();
  }

  return (
    <ChatFrame
      className={FRAME_CLASS}
      dock={pending ? (
        <div key={String(again)} className="[&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent" onClickCapture={answerLocally} onKeyDownCapture={handlePasteEnter}>
          <TodayCard request={request} />
        </div>
      ) : undefined}
    >
      <SignInContext />
      <div aria-live="polite" className="flex flex-col gap-0.5">
        {first !== null && (
          <Step
            icon="key"
            label={first === "deny" ? "Left the password field empty" : "Filled the password field"}
            meta={first === "chat" ? "Allowed in this chat" : undefined}
          />
        )}
        {first !== null && first !== "deny" && !again ? (
          <div>
            <Button type="button" size="xs" variant="ghost" className="mt-1 text-muted-foreground" onClick={() => setAgain(true)}>
              Fill again on {SITE}
            </Button>
          </div>
        ) : null}
        {again ? <UserTurn>The session timed out. Fill the sign-in again.</UserTurn> : null}
        {again && first === "chat" ? (
          <Step icon="key" label="Filled the password field" meta="Allowed in this chat" />
        ) : null}
        {second !== null ? (
          <Step
            icon="key"
            label={second === "deny" ? "Left the password field empty" : "Filled the password field"}
            meta={second === "chat" ? "Allowed in this chat" : undefined}
          />
        ) : null}
      </div>
    </ChatFrame>
  );
}

function ProposedSignIn({ scenario }: { scenario: Scenario }) {
  const [first, setFirst] = useState<Answer | null>(null);
  const [again, setAgain] = useState(false);
  const [second, setSecond] = useState<Answer | null>(null);
  const { policy, member } = SCENARIOS[scenario];
  const initialOutcome = resolve({ policy, member, chat: CHAT, use: USE });
  const chat = first === "chat" ? { ...CHAT, grants: grantFor(USE, "chat", CHAT) } : CHAT;
  const currentMember = first === "workspace" ? { ...member, grants: grantFor(USE, "workspace", CHAT) } : member;
  const secondOutcome = resolve({ policy, member: currentMember, chat, use: USE });
  const activeOutcome = again ? secondOutcome : initialOutcome;
  const pending = again
    ? second === null && secondOutcome.result === "ask"
    : first === null && initialOutcome.result === "ask";

  function recordAnswer(choice: Answer) {
    if (!pending) return;
    if (choice === "deny" || activeOutcome.offers.some(({ scope, available }) => available && scope === choice)) {
      (again ? setSecond : setFirst)(choice);
    }
  }

  return (
    <ChatFrame
      className={FRAME_CLASS}
      dock={pending ? <SecretUseCard key={String(again)} use={USE} outcome={activeOutcome} onAnswer={recordAnswer} /> : undefined}
    >
      <SignInContext />
      <div aria-live="polite" className="flex flex-col gap-0.5">
        {first !== null ? (
          <UseReceipt
            use={USE}
            state={first === "deny" ? "declined" : "approved"}
            by={YOU}
            scope={first === "deny" ? undefined : first}
          />
        ) : null}
        {first !== null && first !== "deny" && !again ? (
          <div>
            <Button type="button" size="xs" variant="ghost" className="mt-1 text-muted-foreground" onClick={() => setAgain(true)}>
              Fill again on {SITE}
            </Button>
          </div>
        ) : null}
        {again ? <UserTurn>The session timed out. Fill the sign-in again.</UserTurn> : null}
        {again && secondOutcome.result === "auto" ? (
          <UseReceipt use={USE} state="used" by={secondOutcome.by} time="1s" />
        ) : null}
        {second !== null ? (
          <UseReceipt
            use={USE}
            state={second === "deny" ? "declined" : "approved"}
            by={YOU}
            scope={second === "deny" ? undefined : second}
          />
        ) : null}
      </div>
    </ChatFrame>
  );
}

function FillPage() {
  const [scenario, setScenario] = useState<Scenario>("open");
  const [replay, setReplay] = useState(0);
  const outcome = resolve({ ...SCENARIOS[scenario], chat: CHAT, use: USE });
  const allowForChat = outcome.offers.some(({ scope, available }) => scope === "chat" && available);
  const sceneKey = `${scenario}-${replay}`;

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StateTabs
          label="Approval rules"
          value={scenario}
          onChange={setScenario}
          options={[
            { value: "open", label: "Member decides" },
            { value: "finance", label: "Finance asks every time" },
          ]}
        />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setReplay((value) => value + 1)}>Reset</Button>
      </div>
      <Compare
        today={<TodaySignIn key={sceneKey} allowForChat={allowForChat} />}
        proposed={<ProposedSignIn key={sceneKey} scenario={scenario} />}
      />
      <Notes items={[
        <>A password approval applies only to <code className="font-mono">{SITE}</code>, never to any site.</>,
        "Approving for this chat or always lets repeat fills on the same site go through without asking again.",
        "Under Finance rules, standing approvals stay locked and every fill asks again.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-fill-page",
  group: "In chat",
  title: "A password on a website",
  summary: "The built-in browser fills a sign-in field from the password manager.",
  built: true,
  Component: FillPage,
});
