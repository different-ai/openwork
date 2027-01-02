import { Lock } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Compare, Notes, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { TODAY, TodayCard } from "../kit/today";
import { UseReceipt } from "../kit/use-receipt";
import { CHAT, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, host, resolve, type Chat, type OfferScope, type Use } from "../model";

const token = SECRETS.accessToken;
const sealedOrigin = "https://api.example.com";
const sealedSite = host(sealedOrigin);
const sealUse = {
  secrets: [SECRETS.github],
  place: { kind: "request", method: "POST", url: `https://${token.source.from}/oauth/token` },
} satisfies Use;
const itemUse = {
  secrets: [token],
  place: { kind: "request", method: "GET", url: `${sealedOrigin}/v1/items` },
} satisfies Use;
const otherUse: Use = { secrets: [token], place: PLACES.unknownApi };
const check = (use: Use, chat: Chat = CHAT) => resolve({ use, chat, policy: POLICIES.balanced, member: MEMBERS.maya });
const sealOutcome = check(sealUse);
const todayItemOutcome = check(itemUse);
const you = { layer: "member", name: "You" } as const;

const todayItemRequest: typeof TODAY.seal = {
  ...TODAY.seal,
  id: "prototype-seal-follow-up",
  credential: {
    use: { ...itemUse.place, origin: sealedOrigin },
    fills: [{ field: "header Authorization", ask: token.name, kept: true }],
  },
  standing: false,
};

type Destination = "intended" | "other";
type Answer = OfferScope | "deny";

function LocalTodayCard({ request, onAnswer }: { request: typeof TODAY.seal; onAnswer: (answer: "once" | "deny") => void }) {
  return (
    <div
      className="[&>div]:rounded-none [&>div]:border-0 [&>div]:bg-transparent"
      onKeyDownCapture={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.querySelector<HTMLButtonElement>('[data-testid="session-computer-credential-allow"]')?.click();
      }}
      onClickCapture={(event) => {
        if (!(event.target instanceof Element)) return;
        const button = event.target.closest<HTMLButtonElement>("button[data-testid]");
        if (!button || button.disabled) return;
        const action = button.dataset.testid;
        if (action !== "session-computer-credential-allow" && action !== "session-computer-credential-dismiss") return;
        event.preventDefault();
        event.stopPropagation();
        onAnswer(action === "session-computer-credential-allow" ? "once" : "deny");
      }}
    >
      <TodayCard key={request.id} request={request} />
    </div>
  );
}

const transcriptClass = "[&>[role=region]]:flex-col [&_[data-testid=prototype-use-receipt]>span:nth-child(2)]:flex-wrap [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:max-w-full [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:whitespace-normal [&_[data-testid=prototype-use-receipt]>span:nth-child(2)>span]:wrap-anywhere";

function TodayScene({ destination }: { destination: Destination }) {
  const [sealAnswer, setSealAnswer] = useState<"once" | "deny" | null>(null);
  const [itemAnswer, setItemAnswer] = useState<"once" | "deny" | null>(null);
  const kept = sealAnswer === "once";
  const dock = sealAnswer === null && sealOutcome.result === "ask"
    ? <LocalTodayCard request={TODAY.seal} onAnswer={setSealAnswer} />
    : kept && itemAnswer === null && todayItemOutcome.result === "ask"
      ? <LocalTodayCard request={todayItemRequest} onAnswer={setItemAnswer} />
      : undefined;

  return (
    <ChatFrame height={660} dock={dock} className={transcriptClass}>
      <UserTurn>Sign in and list my items.</UserTurn>
      <div aria-live="polite" className="flex flex-col gap-0.5">
        {sealAnswer === null ? <Step icon="globe" label={<>Ready to sign in on <code className="font-mono">{token.source.from}</code></>} />
          : <UseReceipt use={sealUse} state={kept ? "approved" : "declined"} by={you} scope="once" />}
        {sealAnswer === "deny" ? <AgentTurn>Stopped before signing in.</AgentTurn> : null}
        {kept && (itemAnswer === null
          ? <UseReceipt use={itemUse} state="waiting" by={todayItemOutcome.by} />
          : <UseReceipt use={itemUse} state={itemAnswer === "once" ? "approved" : "declined"} by={you} scope="once" />)}
        {kept && itemAnswer === "deny" ? <AgentTurn>Didn’t send the token to <code className="font-mono">{sealedSite}</code>.</AgentTurn> : null}
        {kept && itemAnswer === "once" && destination === "intended" ? (
          <AgentTurn>Listed 12 items from <code className="font-mono">{sealedSite}</code>.</AgentTurn>
        ) : null}
        {kept && itemAnswer === "once" && destination === "other" && (
          <AgentTurn>
            <p className="flex items-start gap-2 text-sm text-muted-foreground">
              <Lock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.5} />
              <span>OpenWork kept this token for <code className="font-mono">{sealedSite}</code> only. It isn’t available on <code className="font-mono">{host(PLACES.unknownApi.url)}</code>.</span>
            </p>
          </AgentTurn>
        )}
      </div>
    </ChatFrame>
  );
}

function ProposedScene({ destination }: { destination: Destination }) {
  const [sealAnswer, setSealAnswer] = useState<Answer | null>(null);
  const [otherAnswer, setOtherAnswer] = useState<Answer | null>(null);
  const kept = sealAnswer !== null && sealAnswer !== "deny";
  const chat: Chat = kept ? {
    ...CHAT,
    grants: [
      ...CHAT.grants,
      ...grantFor(sealUse, sealAnswer, CHAT),
      ...grantFor(itemUse, "chat", CHAT),
    ],
  } : CHAT;
  const itemOutcome = check(itemUse, chat);
  const otherOutcome = check(otherUse, chat);
  const tryingOther = kept && destination === "other";

  function answerSeal(next: Answer) {
    if (next === "deny" || sealOutcome.offers.some(({ scope, available }) => scope === next && available)) {
      setSealAnswer(next);
    }
  }

  function answerOther(next: Answer) {
    if (next === "deny" || otherOutcome.offers.some(({ scope, available }) => scope === next && available)) {
      setOtherAnswer(next);
    }
  }

  const dock = sealAnswer === null && sealOutcome.result === "ask" ? (
    <SecretUseCard
      use={sealUse}
      outcome={sealOutcome}
      onAnswer={answerSeal}
      rows={<p>Keeps <code className="font-mono text-dls-text">{token.name}</code> from the answer, for <code className="font-mono text-dls-text">{sealedSite}</code> only.</p>}
    />
  ) : tryingOther && otherAnswer === null && otherOutcome.result === "ask" ? (
    <SecretUseCard
      key="other-site"
      use={otherUse}
      outcome={otherOutcome}
      onAnswer={answerOther}
      notice={{ tone: "warning", text: <><code className="font-mono">{token.name}</code> was kept for <code className="font-mono">{sealedSite}</code>. This sends it somewhere else.</> }}
    />
  ) : undefined;

  return (
    <ChatFrame height={660} dock={dock} className={transcriptClass}>
      <UserTurn>Sign in and list my items.</UserTurn>
      <div aria-live="polite" className="flex flex-col gap-0.5">
        {sealAnswer === null ? <Step icon="globe" label={<>Ready to sign in on <code className="font-mono">{token.source.from}</code></>} />
          : <UseReceipt use={sealUse} state={sealAnswer === "deny" ? "declined" : "approved"} by={you} scope={kept ? sealAnswer : undefined} />}
        {sealAnswer === "deny" ? <AgentTurn>Stopped before signing in.</AgentTurn> : null}
        {kept && itemOutcome.result === "auto" ? <UseReceipt use={itemUse} state="used" by={itemOutcome.by} time="1s" /> : null}
        {kept && itemOutcome.result === "auto" && destination === "intended" ? (
          <AgentTurn>Listed 12 items from <code className="font-mono">{sealedSite}</code> without asking again.</AgentTurn>
        ) : null}
        {tryingOther && (otherAnswer === null
          ? <UseReceipt use={otherUse} state={otherOutcome.result === "blocked" ? "blocked" : "waiting"} by={otherOutcome.by} />
          : <UseReceipt use={otherUse} state={otherAnswer === "deny" ? "declined" : "approved"} by={you} scope={otherAnswer === "deny" ? undefined : otherAnswer} />)}
        {tryingOther && otherAnswer !== null ? (
          <AgentTurn>
            {otherAnswer === "deny"
              ? <>Didn’t send <code className="font-mono">{token.name}</code> to <code className="font-mono">{host(PLACES.unknownApi.url)}</code>.</>
              : <>Sent <code className="font-mono">{token.name}</code> to <code className="font-mono">{host(PLACES.unknownApi.url)}</code>.</>}
          </AgentTurn>
        ) : null}
      </div>
    </ChatFrame>
  );
}

function ChatSealToken() {
  const [destination, setDestination] = useState<Destination>("intended");
  const [replay, setReplay] = useState(0);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StateTabs label="After sign-in" value={destination} onChange={setDestination} options={[
          { value: "intended", label: "Use on the intended site" },
          { value: "other", label: "Try another site" },
        ]} />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => setReplay((count) => count + 1)}>Reset</Button>
      </div>
      <Compare today={<TodayScene key={replay} destination={destination} />} proposed={<ProposedScene key={replay} destination={destination} />} />
      <Notes items={[
        <>The returned token stays hidden from the agent and is bound to <code className="font-mono">{sealedSite}</code> at sign-in.</>,
        <>On <code className="font-mono">{sealedSite}</code>, sign-in approval carries over so follow-up requests run without asking again. Today asks a second time.</>,
        "Sending the token to any other site pauses with a warning and requires a new approval.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-seal-token",
  group: "In chat",
  title: "A token the answer returns",
  summary: "A sign-in request returns an access token that stays hidden from the agent.",
  built: true,
  Component: ChatSealToken,
});
