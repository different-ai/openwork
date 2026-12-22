import { useState, type KeyboardEvent, type MouseEvent } from "react";

import { SecretField } from "@/components/secret-field";
import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Notes, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import { CHAT, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, resolve, type LayerRef, type OfferScope, type OrgPolicy, type Use } from "../model";

const use: Use = { secrets: [SECRETS.gemini], place: PLACES.deploy };
const receiptUse: Use = { ...use, place: { ...PLACES.deploy, command: PLACES.deploy.command.slice(0, 1) } };
const member = MEMBERS.maya;
const you: LayerRef = { layer: "member", name: "You" };
const keptChat = { ...CHAT, grants: [...CHAT.grants, ...grantFor(use, "chat", CHAT)] };
const FRAME_CLASS = "[&>[role=region]]:flex-col [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:flex-wrap [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:max-w-full [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:whitespace-normal [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:wrap-anywhere";
const pasteOff: OrgPolicy = {
  ...POLICIES.balanced,
  everyone: [...POLICIES.balanced.everyone, { id: "paste-off", secret: SECRETS.gemini.id, place: "*", dial: "blocked", locked: true, note: "Pasting private values is off." }],
};

type Scene = "allowed" | "off";
type Answer = Exclude<OfferScope, "workspace"> | "deny";
type TodayAnswer = { decision: "run" | "always" | "deny"; kept: boolean };

function Intro() {
  return (
    <>
      <UserTurn>Deploy the Gemini integration to staging.</UserTurn>
      <AgentTurn>I need your Gemini key to run the deployment.</AgentTurn>
    </>
  );
}

function RunAgain({ onClick }: { onClick: () => void }) {
  return <Button type="button" size="xs" variant="ghost" className="mt-2 text-muted-foreground" onClick={onClick}>Run again</Button>;
}

function TodayChat() {
  const [first, setFirst] = useState<TodayAnswer | null>(null);
  const [second, setSecond] = useState<TodayAnswer | null>(null);
  const [again, setAgain] = useState(false);
  const [reused, setReused] = useState(false);
  const pending = again ? !second : !first;
  const kept = again && first?.kept === true;
  const credential = TODAY.paste.credential;
  const request = kept && credential ? {
    ...TODAY.paste,
    credential: { ...credential, fills: credential.fills?.map((fill) => fill.ask === undefined ? fill : { ...fill, kept: true as const }) },
  } : TODAY.paste;

  function record(decision: TodayAnswer["decision"], panel: HTMLElement) {
    const isKept = panel.querySelector('[data-testid="session-computer-credential-keep"]')?.getAttribute("aria-checked") === "true";
    const hasPaste = panel.querySelector('[data-testid="session-computer-credential-paste"]') !== null;
    const response = { decision, kept: decision !== "deny" && (hasPaste ? isKept : kept) };
    (again ? setSecond : setFirst)(response);
  }

  function watchClick(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button:not(:disabled)");
    const action = button?.getAttribute("data-testid");
    if (action !== "session-computer-credential-allow" && action !== "session-computer-credential-always" && action !== "session-computer-credential-dismiss") return;
    event.preventDefault();
    event.stopPropagation();
    record(action === "session-computer-credential-allow" ? "run" : action === "session-computer-credential-always" ? "always" : "deny", event.currentTarget);
  }

  function watchEnter(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement
      && event.target.dataset.testid === "session-computer-credential-paste" && event.target.value.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      record("run", event.currentTarget);
    }
  }

  const dock = pending ? (
    <div className="[&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent" onClickCapture={watchClick} onKeyDownCapture={watchEnter}>
      <TodayCard key={String(again)} request={request} />
    </div>
  ) : undefined;
  return (
    <ChatFrame className={FRAME_CLASS} dock={dock} height={580}>
      <Intro />
      <div aria-live="polite" className="flex flex-col gap-0.5">
        {first ? <UseReceipt use={receiptUse} state={first.decision === "deny" ? "declined" : "approved"} by={you} scope="once" /> : null}
        {first && first.decision !== "deny" && !again ? <div><RunAgain onClick={() => setAgain(true)} /></div> : null}
        {again ? <UserTurn>Run the deployment again.</UserTurn> : null}
        {second ? <UseReceipt use={receiptUse} state={second.decision === "deny" ? "declined" : "approved"} by={you} scope={second.decision === "always" ? "chat" : "once"} /> : null}
        {second?.decision === "always" && !reused ? <div><RunAgain onClick={() => setReused(true)} /></div> : null}
        {reused ? (
          <>
            <UserTurn>Run the same deployment once more.</UserTurn>
            <UseReceipt use={receiptUse} state="used" by={resolve({ policy: POLICIES.balanced, member, chat: keptChat, use }).by} />
          </>
        ) : null}
      </div>
    </ChatFrame>
  );
}

function ProposedChat({ scene }: { scene: Scene }) {
  const [ready, setReady] = useState(false);
  const [first, setFirst] = useState<Answer | null>(null);
  const [second, setSecond] = useState<Answer | null>(null);
  const [again, setAgain] = useState(false);
  const [third, setThird] = useState(false);
  const policy = scene === "off" ? pasteOff : POLICIES.balanced;
  const hasChatGrant = first === "chat" || second === "chat";
  const chat = hasChatGrant ? keptChat : CHAT;
  const decision = resolve({ policy, member, chat, use });
  const outcome = {
    ...decision,
    offers: decision.offers.map((offer) => offer.scope === "workspace" && !offer.available ? {
      ...offer,
      lockedReason: "Pasted values only stay in memory for this chat.",
    } : offer),
  };

  function answer(next: OfferScope | "deny") {
    if (decision.result !== "ask" || next === "workspace") return;
    if (next !== "deny" && (!ready || !decision.offers.some((offer) => offer.scope === next && offer.available))) return;
    (again ? setSecond : setFirst)(next);
    setReady(false);
  }

  function receipt(response: Answer) {
    return response === "deny"
      ? <UseReceipt use={receiptUse} state="declined" by={you} />
      : <UseReceipt use={receiptUse} state="approved" by={you} scope={response} />;
  }

  const pending = decision.result === "ask" && (again ? !second : !first);
  return (
    <ChatFrame className={FRAME_CLASS} height={580} dock={pending ? (
      <SecretUseCard
        key={String(again)}
        use={use}
        outcome={outcome}
        ready={ready}
        onAnswer={answer}
        rows={<div className="py-1.5"><SecretField
          id="paste-gemini-prototype"
          label={`Paste ${SECRETS.gemini.name}`}
          labelHidden
          placeholder="Paste a demo Gemini key"
          className="bg-dls-surface"
          onValueChange={setReady}
          onSubmit={() => answer(decision.suggested)}
        /></div>}
      />
    ) : undefined}>
      <Intro />
      <div aria-live="polite" className="flex flex-col gap-0.5">
        {decision.result === "blocked" ? (
          <div>
            <UseReceipt use={receiptUse} state="blocked" by={decision.by} />
            <p className="pl-6 text-xs text-muted-foreground">Pasting private values is turned off by your organization.</p>
          </div>
        ) : (
          <>
            {first ? receipt(first) : null}
            {first && first !== "deny" && !again ? <div><RunAgain onClick={() => setAgain(true)} /></div> : null}
            {again ? <UserTurn>Run the deployment again.</UserTurn> : null}
            {again && first === "chat" && decision.result === "auto" ? (
              <div>
                <UseReceipt use={receiptUse} state="used" by={decision.by} time="1s" />
                <p className="pl-6 text-xs text-muted-foreground">Kept in memory for this chat.</p>
              </div>
            ) : null}
            {second ? receipt(second) : null}
            {second === "chat" && !third ? <div><RunAgain onClick={() => setThird(true)} /></div> : null}
            {third && decision.result === "auto" ? (
              <>
                <UserTurn>Run the same deployment once more.</UserTurn>
                <div>
                  <UseReceipt use={receiptUse} state="used" by={decision.by} time="1s" />
                  <p className="pl-6 text-xs text-muted-foreground">Kept in memory for this chat.</p>
                </div>
              </>
            ) : null}
          </>
        )}
      </div>
    </ChatFrame>
  );
}

function ChatPasteValue() {
  const [scene, setScene] = useState<Scene>("allowed");
  const [replay, setReplay] = useState(0);
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StateTabs label="Organization rule" value={scene} onChange={setScene} options={[
          { value: "allowed", label: "Pasting is on" },
          { value: "off", label: "Pasting is off" },
        ]} />
        <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setReplay((next) => next + 1)}>Reset</Button>
      </div>
      <Compare today={<TodayChat key={replay} />} proposed={<ProposedChat key={`${scene}-${replay}`} scene={scene} />} />
      <Notes items={[
        "Today, keeping a pasted value and allowing repeat runs are separate choices.",
        "Allow for this chat does both — follow-up runs reuse the kept value without asking again.",
        "Always allow stays locked: pasted values live in memory only and clear when this chat ends.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-paste-value",
  group: "In chat",
  title: "A value the person pastes",
  summary: "No command can print it, so you paste the value when asked.",
  built: true,
  Component: ChatPasteValue,
});
