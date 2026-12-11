import { useState, type MouseEvent } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Notes } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import { CHAT, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, resolve, type Chat, type Member, type OfferScope, type Use } from "../model";

type RequestUse = Use & { place: typeof PLACES.freestyleApi };
type Answer = OfferScope | "deny";
type Receipt = Omit<Parameters<typeof UseReceipt>[0], "use">;

const FIRST: RequestUse = { secrets: [SECRETS.freestyle], place: PLACES.freestyleApi };
const USAGE: RequestUse = { ...FIRST, place: { ...FIRST.place, url: new URL("/v1/usage", FIRST.place.url).href } };
const REQUESTS = [FIRST, FIRST, FIRST, USAGE];
const FRAME_CLASS = "[&>[role=region]]:flex-col [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:flex-wrap [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:max-w-full [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:whitespace-normal [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:wrap-anywhere";
const FRAME_HEIGHT = 640;
const YOU = { layer: "member", name: "You" } as const;
const rules = { policy: POLICIES.open, member: MEMBERS.maya };

function Transcript({ receipts }: { receipts: Receipt[] }) {
  const declined = receipts.at(-1)?.state === "declined";
  const finished = receipts.length === REQUESTS.length && !declined;

  return (
    <>
      <UserTurn>Check which Freestyle VMs are running and look up their usage.</UserTurn>
      <AgentTurn>I’ll check the VM list and usage separately.</AgentTurn>
      <div aria-live="polite" className="flex flex-col gap-0.5">
        {receipts.map((receipt, index) => (
          <div key={index}>
            {REQUESTS[index] === USAGE && receipt.state !== "declined" ? (
              <Step icon="globe" label={<>Looked up usage at <code className="font-mono">{new URL(USAGE.place.url).pathname}</code></>} />
            ) : null}
            <UseReceipt {...receipt} use={REQUESTS[index]} />
          </div>
        ))}
        {finished ? <AgentTurn>Two VMs are running. Usage is 14.2 compute hours this month.</AgentTurn> : null}
        {declined ? <AgentTurn>I didn’t send the request to <code className="font-mono">api.freestyle.sh</code>.</AgentTurn> : null}
      </div>
    </>
  );
}

function TodayRequestChat() {
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const use = receipts.at(-1)?.state === "declined" ? undefined : REQUESTS[receipts.length];
  const original = TODAY.requestSite;
  const request = use === USAGE && original.credential
    ? { ...original, id: "prototype-requestSite-usage", credential: { ...original.credential, use: { ...USAGE.place, origin: new URL(USAGE.place.url).origin } } }
    : original;

  function answerToday(event: MouseEvent<HTMLDivElement>) {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>("button[data-testid]");
    const action = button?.dataset.testid;
    if (!use || !action || button?.disabled) return;
    const answers: Record<string, Answer> = {
      "session-computer-credential-allow": "once",
      "session-computer-credential-always": "chat",
      "session-computer-credential-dismiss": "deny",
    };
    const answer = answers[action];
    if (!answer) return;
    event.preventDefault();
    event.stopPropagation();
    const next: Receipt[] = [...receipts, answer === "deny"
      ? { state: "declined", by: YOU }
      : { state: "approved", by: YOU, scope: answer }];
    if (answer === "chat") {
      for (const following of REQUESTS.slice(next.length)) {
        if (following.place.method !== use.place.method || following.place.url !== use.place.url) break;
        next.push({ state: "used", by: { layer: "chat", name: "This chat" } });
      }
    }
    setReceipts(next);
  }

  return (
    <ChatFrame className={FRAME_CLASS} height={FRAME_HEIGHT} dock={use ? (
      <div key={receipts.length} onClickCapture={answerToday} className="[&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent">
        <TodayCard request={request} />
      </div>
    ) : null}>
      <Transcript receipts={receipts} />
    </ChatFrame>
  );
}

function ProposedRequestChat() {
  const [run, setRun] = useState<{ receipts: Receipt[]; chat: Chat; member: Member }>({ receipts: [], chat: CHAT, member: rules.member });
  const use = run.receipts.at(-1)?.state === "declined" ? undefined : REQUESTS[run.receipts.length];
  const outcome = use ? resolve({ ...rules, chat: run.chat, member: run.member, use }) : undefined;

  function answerProposed(answer: Answer) {
    if (!use || outcome?.result !== "ask") return;
    if (answer === "deny") {
      setRun({ ...run, receipts: [...run.receipts, { state: "declined", by: YOU }] });
      return;
    }
    if (!outcome.offers.some((offer) => offer.scope === answer && offer.available)) return;

    const chat = answer === "chat" ? { ...run.chat, grants: [...run.chat.grants, ...grantFor(use, "chat", CHAT)] } : run.chat;
    const member = answer === "workspace" ? { ...run.member, grants: [...run.member.grants, ...grantFor(use, "workspace", CHAT)] } : run.member;
    const receipts: Receipt[] = [...run.receipts, { state: "approved", by: YOU, scope: answer }];
    for (const following of REQUESTS.slice(receipts.length)) {
      const next = resolve({ ...rules, chat, member, use: following });
      if (next.result === "ask") break;
      receipts.push({ state: next.result === "auto" ? "used" : "blocked", by: next.by });
    }
    setRun({ receipts, chat, member });
  }

  return (
    <ChatFrame className={FRAME_CLASS} height={FRAME_HEIGHT} dock={use && outcome?.result === "ask" ? (
      <SecretUseCard key={run.receipts.length} use={use} outcome={outcome} onAnswer={answerProposed} />
    ) : null}>
      <Transcript receipts={run.receipts} />
    </ChatFrame>
  );
}

function RequestSite() {
  const [replay, setReplay] = useState(0);
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex justify-end">
        <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setReplay((count) => count + 1)}>Reset</Button>
      </div>
      <Compare key={replay} today={<TodayRequestChat />} proposed={<ProposedRequestChat />} />
      <Notes items={[
        <>Approving for this chat covers any path on <code className="font-mono">api.freestyle.sh</code> without asking again, and never reaches other sites.</>,
        <>Today’s approval stops at one exact URL, so a follow-up to <code className="font-mono">/v1/usage</code> asks again.</>,
        "The full address is under Technical details. Redirects are still not followed and the key never goes in the URL.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-request-site",
  group: "In chat",
  title: "A key sent to an API",
  summary: "An HTTPS request with the key in a header, instead of running a program.",
  built: true,
  Component: RequestSite,
});
