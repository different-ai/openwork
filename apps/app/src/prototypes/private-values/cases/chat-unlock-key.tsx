import { useState, type ReactNode } from "react";
import { Clock } from "lucide-react";

import { SecretField } from "@/components/secret-field";
import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { CHAT, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, host, resolve, type Chat, type LayerRef, type Member, type OfferScope, type Use } from "../model";
import { Compare, Notes, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";

const first: Use = { secrets: [SECRETS.payroll], place: PLACES.payrollPage };
const repeat: Use = { ...first, place: { ...PLACES.payrollPage, url: new URL("/documents", PLACES.payrollPage.url).href } };
const newSite: Use = { ...first, place: { ...PLACES.payrollPage, url: "https://benefits.example.com/signin" } };
const payrollSite = host(PLACES.payrollPage.url);
const you: LayerRef = { layer: "member", name: "You" };
const policy = POLICIES.open;
const frameHeight = 620;
const frameClass = "[&>[role=region]]:flex-col [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:flex-wrap [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:max-w-full [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:whitespace-normal [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:wrap-anywhere";
const task = "Open my payroll documents and check my benefits portal.";

type Answer = OfferScope | "deny";
type Scene = "first" | "expired";

function SiteFlow() {
  const [answers, setAnswers] = useState<Partial<Record<number, Answer>>>({});
  const [ready, setReady] = useState(false);
  const receipts: ReactNode[] = [];
  let chat: Chat = CHAT;
  let member: Member = MEMBERS.maya;
  let dock: ReactNode = null;
  let declined = false;
  let completed = true;

  for (const [index, use] of [first, repeat, newSite].entries()) {
    const outcome = resolve({ policy, member, chat, use });
    const answer = answers[index];

    if (outcome.result === "blocked") {
      receipts.push(<UseReceipt key={index} use={use} state="blocked" by={outcome.by} />);
      completed = false;
      break;
    }
    if (outcome.result === "auto") {
      receipts.push(<UseReceipt key={index} use={use} state="used" by={outcome.by} time="1s" />);
      continue;
    }
    if (answer === undefined) {
      completed = false;
      const suggested = outcome.offers.find((offer) => offer.scope === outcome.suggested && offer.available);
      const submit = (next: Answer) => {
        if (next !== "deny" && (!outcome.offers.some((offer) => offer.scope === next && offer.available) || (index === 0 && !ready))) return;
        setReady(false);
        setAnswers((previous) => ({ ...previous, [index]: next }));
      };
      const notice = index === 1
        ? { tone: "neutral" as const, text: "Bitwarden is already unlocked for this chat." }
        : index === 2
          ? { tone: "neutral" as const, text: "Bitwarden is unlocked for this chat. This is a new site." }
          : undefined;
      dock = (
        <SecretUseCard
          key={index}
          use={use}
          outcome={outcome}
          ready={index !== 0 || ready}
          onAnswer={submit}
          notice={notice}
          rows={index === 0 ? (
            <div className="mt-1.5 border-t border-dls-border pt-2 pb-1">
              <SecretField
                id="vault-first-unlock"
                label="Unlock Bitwarden"
                labelClassName="text-xs text-dls-text"
                placeholder="Paste a demo session key"
                onValueChange={setReady}
                onSubmit={() => { if (suggested) submit(suggested.scope); }}
              />
            </div>
          ) : undefined}
        />
      );
      break;
    }
    if (answer === "deny") {
      receipts.push(<UseReceipt key={index} use={use} state="declined" by={you} />);
      declined = true;
      completed = false;
      break;
    }
    receipts.push(<UseReceipt key={index} use={use} state="approved" by={you} scope={answer} />);
    if (answer === "chat") chat = { ...chat, grants: [...chat.grants, ...grantFor(use, "chat", CHAT)] };
    if (answer === "workspace") member = { ...member, grants: [...member.grants, ...grantFor(use, "workspace", CHAT)] };
  }

  return (
    <ChatFrame height={frameHeight} className={frameClass} dock={dock}>
      <UserTurn>{task}</UserTurn>
      <div aria-live="polite" className="flex flex-col gap-0.5">
        {receipts}
        {completed ? <AgentTurn>Opened your payroll documents and signed in to your benefits portal.</AgentTurn> : null}
        {declined ? <AgentTurn>Stopped before filling the password.</AgentTurn> : null}
      </div>
    </ChatFrame>
  );
}

function ExpiredFlow() {
  const [state, setState] = useState<"waiting" | "unlocking" | "unlocked">("waiting");
  const [ready, setReady] = useState(false);
  const chat = { ...CHAT, grants: grantFor(first, "chat", CHAT) };
  const outcome = resolve({ policy, member: MEMBERS.maya, chat, use: repeat });

  function unlock() {
    if (!ready) return;
    setReady(false);
    setState("unlocked");
  }
  function cancel() {
    setReady(false);
    setState("waiting");
  }

  return (
    <ChatFrame
      height={frameHeight}
      className={frameClass}
      dock={state === "unlocking" && outcome.result === "auto" ? (
        <section aria-label="Unlock Bitwarden" className="flex flex-col gap-3 px-4 py-3">
          <div className="space-y-1">
            <p className="text-[13px] font-medium leading-5 text-dls-text">Unlock Bitwarden to continue</p>
            <p className="text-xs text-muted-foreground">
              Your approval for <code className="font-mono">{payrollSite}</code> still stands.
            </p>
          </div>
          <SecretField id="vault-unlock-again" label="Bitwarden session key" labelHidden placeholder="Paste a demo session key" onValueChange={setReady} onSubmit={unlock} />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={cancel}>Not now</Button>
            <Button type="button" size="sm" disabled={!ready} onClick={unlock}>Unlock Bitwarden</Button>
          </div>
        </section>
      ) : null}
    >
      <UserTurn>{task}</UserTurn>
      <div aria-live="polite" className="flex flex-col gap-0.5">
        <UseReceipt use={first} state="approved" by={you} scope="chat" />
        {outcome.result === "auto" && state === "unlocked" ? (
          <>
            <UseReceipt use={repeat} state="used" by={outcome.by} time="1s" />
            <AgentTurn>Opened your payroll documents.</AgentTurn>
          </>
        ) : outcome.result === "auto" ? (
          <div data-state="waiting" className="flex min-h-6.5 items-center gap-2 text-sm text-muted-foreground">
            <Clock className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            <span className="flex-1">Bitwarden locked — waiting for a new session key</span>
            {state === "waiting" ? <Button type="button" variant="ghost" size="xs" onClick={() => setState("unlocking")}>Unlock again</Button> : null}
          </div>
        ) : null}
      </div>
    </ChatFrame>
  );
}

function TodayFlow({ expired }: { expired: boolean }) {
  const [answer, setAnswer] = useState<"allow" | "deny" | null>(null);

  return (
    <ChatFrame
      height={frameHeight}
      className={frameClass}
      dock={answer === null ? (
        <div
          className="[&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent"
          onClickCapture={(event) => {
            if (!(event.target instanceof Element)) return;
            const button = event.target.closest<HTMLButtonElement>("button[data-testid]");
            if (!button || button.disabled) return;
            const id = button.dataset.testid;
            if (id !== "session-computer-credential-dismiss" && id !== "session-computer-credential-allow") return;
            event.preventDefault();
            event.stopPropagation();
            setAnswer(id === "session-computer-credential-allow" ? "allow" : "deny");
          }}
          onKeyDownCapture={(event) => {
            if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.dataset.testid !== "session-computer-credential-paste") return;
            const allow = event.currentTarget.querySelector<HTMLButtonElement>('[data-testid="session-computer-credential-allow"]');
            if (allow && !allow.disabled) {
              event.preventDefault();
              event.stopPropagation();
              setAnswer("allow");
            }
          }}
        >
          <TodayCard request={TODAY.unlock} />
        </div>
      ) : null}
    >
      <UserTurn>{task}</UserTurn>
      <div aria-live="polite" className="flex flex-col gap-0.5">
        {expired ? <UseReceipt use={first} state="approved" by={you} scope="once" /> : null}
        {answer !== null ? (
          <UseReceipt use={expired ? repeat : first} state={answer === "allow" ? "approved" : "declined"} by={you} scope="once" />
        ) : null}
      </div>
    </ChatFrame>
  );
}

function VaultUnlockCase() {
  const [scene, setScene] = useState<Scene>("first");
  const [replay, setReplay] = useState(0);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StateTabs label="Vault state" value={scene} onChange={setScene} options={[
          { value: "first", label: "First unlock" },
          { value: "expired", label: "Key expired" },
        ]} />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setReplay((count) => count + 1)}>Reset</Button>
      </div>
      <Compare
        today={<TodayFlow key={`${scene}-${replay}`} expired={scene === "expired"} />}
        proposed={scene === "expired" ? <ExpiredFlow key={replay} /> : <SiteFlow key={replay} />}
      />
      <Notes items={[
        "Bitwarden stays unlocked for this chat, so repeat fills on the same site run without asking again.",
        "Unlocking the vault is separate from site permission — a new site still asks before filling the password.",
        "When the session key expires, you only unlock Bitwarden again; already-approved sites resume automatically.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-unlock-key",
  group: "In chat",
  title: "A vault that needs unlocking",
  summary: "The password manager needs a session key before it can fetch the password.",
  built: true,
  Component: VaultUnlockCase,
});
