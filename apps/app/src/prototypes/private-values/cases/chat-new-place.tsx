import { useState } from "react";
import { AlertTriangle } from "lucide-react";

import { Button } from "@/components/ui/button";

import { defineCase } from "../case";
import { Notes, Stage, StateTabs } from "../kit/case-layout";
import { AgentTurn, ChatFrame, UserTurn } from "../kit/chat-frame";
import { ChatSecretsPill } from "../kit/chat-secrets-pill";
import { SecretUseCard } from "../kit/secret-use-card";
import { UseReceipt } from "../kit/use-receipt";
import { WhyStack } from "../kit/why-stack";
import {
  CHAT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS,
  grantFor, grantPlace, placeName, resolve,
  type LayerRef, type OfferScope, type OrgPolicy, type Use,
} from "../model";

const SECOND_USE: Use = { ...FIRST_USE, place: PLACES.listVms };
const COMMAND_RUNS: Array<{ use: Use; time: string }> = [
  { use: FIRST_USE, time: "2s" },
  { use: SECOND_USE, time: "1s" },
];
const SITE_USE: Use = { secrets: [SECRETS.freestyle], place: PLACES.unknownApi };
const SITE = placeName(SITE_USE.place);
const PROGRAM_CHAT = { ...CHAT, handsOff: true, grants: grantFor(FIRST_USE, "chat", CHAT) };
const MEMBER = { ...MEMBERS.maya, dial: "every_time" as const };
const SITE_POLICY: OrgPolicy = {
  ...POLICIES.open,
  everyone: [
    { id: "block-sites", secret: "*", place: "sites", dial: "blocked", note: "Only approved sites may receive secrets." },
    { id: "allow-freestyle", secret: "*", place: grantPlace(PLACES.freestyleApi), dial: "pre_approved" },
  ],
};
const YOU: LayerRef = { layer: "member", name: "You" };

type Scene = "pending" | "allowed" | "declined" | "blocked";
type State = { scene: "allowed"; scope: OfferScope } | { scene: Exclude<Scene, "allowed"> };

function ChatNewPlace() {
  const [state, setState] = useState<State>({ scene: "pending" });
  const [requested, setRequested] = useState(false);
  const policy = state.scene === "blocked" ? SITE_POLICY : POLICIES.open;
  const context = { policy, member: MEMBER, chat: PROGRAM_CHAT };
  const siteOutcome = resolve({ ...context, use: SITE_USE });
  const pending = siteOutcome.result === "ask" && state.scene === "pending";
  const declined = siteOutcome.result === "ask" && state.scene === "declined";
  const approval = state.scene === "allowed"
    ? siteOutcome.offers.find((offer) => offer.scope === state.scope && offer.available)
    : undefined;

  const stageHint = siteOutcome.result === "blocked"
    ? `Blocked by ${SITE_POLICY.name}`
    : pending
      ? "Paused for new site"
      : approval
        ? `Allowed for ${SITE}`
        : "Declined";

  const pillItems = [
    {
      secret: SECRETS.freestyle,
      scope: "chat" as const,
      by: YOU,
      where: approval && approval.scope !== "once"
        ? `Any command and ${SITE} in this chat`
        : "Any command in this chat",
      uses: approval ? 3 : 2,
    },
  ];

  function answer(scope: OfferScope | "deny") {
    if (siteOutcome.result !== "ask") return;
    if (scope === "deny") setState({ scene: "declined" });
    else if (siteOutcome.offers.some((offer) => offer.scope === scope && offer.available)) {
      setState({ scene: "allowed", scope });
    }
  }

  function selectScene(scene: Scene) {
    setRequested(false);
    if (scene === "allowed") setState({ scene, scope: "once" });
    else setState({ scene });
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex w-full max-w-[760px] flex-wrap items-center justify-between gap-2">
        <StateTabs<Scene>
          label="Show state"
          value={state.scene}
          onChange={selectScene}
          options={[
            { value: "pending", label: "Asking" },
            { value: "allowed", label: "Allowed" },
            { value: "declined", label: "Declined" },
            { value: "blocked", label: "Blocked by Acme" },
          ]}
        />
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => selectScene("pending")}>
          Reset
        </Button>
      </div>
      <Stage label="Proposed" hint={stageHint} className="w-full max-w-[760px]">
        <ChatFrame
          height={520}
          pills={<ChatSecretsPill items={pillItems} handsOff />}
          dock={pending ? (
            <SecretUseCard
              use={SITE_USE}
              outcome={siteOutcome}
              onAnswer={answer}
              notice={{
                tone: "warning",
                text: (
                  <div className="flex items-start gap-2 rounded-md border-l-2 border-amber-8 bg-amber-2 px-2.5 py-1.5 text-amber-11">
                    <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} />
                    <span>
                      <code className="font-mono">{SECRETS.freestyle.name}</code> is only allowed for commands in this chat. This sends it to <code className="font-mono">{SITE}</code>.
                    </span>
                  </div>
                ),
              }}
            />
          ) : undefined}
        >
          <UserTurn>Summarize my Freestyle VMs.</UserTurn>
          <AgentTurn>I checked which VMs are running and which are idle.</AgentTurn>
          <div className="space-y-0.5">
            {COMMAND_RUNS.map(({ use, time }) => {
              const outcome = resolve({ ...context, use });
              return outcome.result === "auto"
                ? <UseReceipt key={placeName(use.place)} use={use} state="used" by={outcome.by} time={time} />
                : null;
            })}
          </div>
          <div aria-live="polite" className="mt-1 space-y-1.5">
            {siteOutcome.result === "blocked" ? (
              <div className="space-y-1">
                <UseReceipt
                  use={SITE_USE}
                  state="blocked"
                  by={siteOutcome.by}
                  action={{ label: requested ? "Undo" : "Request access", onClick: () => setRequested(!requested) }}
                />
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-6 text-xs text-muted-foreground">
                  <span>Only approved sites may receive secrets. An admin of {SITE_POLICY.name} can change this.</span>
                  <WhyStack trace={siteOutcome.trace} variant="popover" triggerLabel="Why was this blocked?" />
                </div>
                {requested ? (
                  <p role="status" className="pl-6 text-xs text-muted-foreground">Requested today</p>
                ) : null}
              </div>
            ) : null}
            {siteOutcome.result === "auto" ? <UseReceipt use={SITE_USE} state="used" by={siteOutcome.by} time="1s" /> : null}
            {siteOutcome.result === "ask" && approval ? (
              <>
                <UseReceipt use={SITE_USE} state="approved" by={YOU} scope={approval.scope} time="1s" />
                <AgentTurn>Sent the VM summary to <code className="font-mono">{SITE}</code>.</AgentTurn>
              </>
            ) : null}
            {declined ? <UseReceipt use={SITE_USE} state="declined" by={YOU} /> : null}
            {declined || siteOutcome.result === "blocked" ? (
              <AgentTurn>I finished the summary locally without sending the key to <code className="font-mono">{SITE}</code>.</AgentTurn>
            ) : null}
          </div>
        </ChatFrame>
      </Stage>
      <Notes items={[
        "A chat approval covers this key for commands, not for new websites.",
        "Sending the key to an unapproved site pauses and asks again, even while this chat is not asking for commands.",
        "If Acme blocks unapproved sites, the request stops before asking with a neutral lock and names who can change it.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "chat-new-place",
  group: "In chat",
  title: "A known key going somewhere new",
  summary: "The key is allowed for this chat, then the agent tries to send it to a site nobody approved.",
  built: true,
  Component: ChatNewPlace,
});
