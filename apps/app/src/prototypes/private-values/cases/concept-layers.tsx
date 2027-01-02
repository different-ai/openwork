import { Lock } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { defineCase } from "../case";
import { MemberTabs, Notes, PolicyTabs, Stage, type MemberName } from "../kit/case-layout";
import { AgentTurn, ChatFrame, Step, UserTurn } from "../kit/chat-frame";
import { SecretUseCard } from "../kit/secret-use-card";
import { UseReceipt } from "../kit/use-receipt";
import {
  CHAT, DIALS, DIAL_LABEL, DIAL_SHORT, FIRST_USE, MEMBERS, MEMBER_DIALS, MEMBER_DIAL_LABEL, POLICIES,
  grantFor, orgBound, resolve, secretNames,
  type Bound, type Dial, type LayerId, type Member, type MemberDial, type OfferScope, type OrgPolicy, type Outcome,
  type PolicyName, type TraceStep,
} from "../model";

const YOU = { layer: "member", name: "You" } as const;
const LAYERS: LayerId[] = ["org", "team", "member", "chat"];
const LAYER_ROLE: Record<LayerId, string> = { org: "Org", team: "Team", member: "Member", chat: "Chat" };
const SCOPE_BY_DIAL: Record<MemberDial, OfferScope> = { every_time: "once", per_chat: "chat", remember: "workspace" };
const DECISION = { ask: "Asks first", auto: "Allows use", blocked: "Blocks use" } as const;
const DIAL_EXPLAIN: Record<Dial, string> = {
  blocked: "Refused before the member is asked.",
  ask_every_time: "Approves every use. No standing approval.",
  member_chat: "May approve for one chat. Nothing is saved after.",
  member_always: "May approve once, for a chat, or always.",
  pre_approved: "Used without asking. Members can still choose to be asked.",
};
const MEMBER_DIAL_EXPLAIN: Record<MemberDial, string> = {
  every_time: "Confirm every use of a secret.",
  per_chat: "Approve once, then reuse in that chat.",
  remember: "Approve once, then reuse in this workspace.",
};

type Answer = OfferScope | "deny" | null;

function completeTrace(policy: OrgPolicy, member: Member, bound: Bound, outcome: Outcome, answer: Answer): TraceStep[] {
  const teamNames = policy.teams.filter(({ id }) => member.teamIds.includes(id)).map(({ name }) => name).join(" and ");
  const teamOnly = orgBound({ ...policy, everyone: [] }, member, FIRST_USE);
  const steps = LAYERS.map((layer) => {
    const step = outcome.trace.find((item) => item.layer.layer === layer);
    if (step) return step;
    if (layer === "team") {
      const overridden = bound.locked && teamOnly.by.layer === "team";
      return {
        layer: { layer, name: overridden ? teamOnly.by.name : teamNames || "No team" },
        text: overridden ? `${DIAL_LABEL[teamOnly.dial]}. ${bound.by.name} sets the rule.` : "Uses Everyone’s rule.",
        effect: "passes" as const,
      };
    }
    return { layer: { layer, name: "This chat" }, text: "Nothing to decide.", effect: "passes" as const };
  });

  if (answer === "once" || answer === "deny") {
    return steps.map((step) => step.layer.layer === "chat"
      ? {
        ...step,
        decisive: true,
        effect: answer === "once" ? "allows" : "blocks",
        text: answer === "once" ? `You allowed ${secretNames(FIRST_USE.secrets)} once in this chat.` : "You declined this request.",
      }
      : { ...step, decisive: false });
  }
  return steps;
}

function DecisionLayers({ trace, bound, outcome, answer }: { trace: TraceStep[]; bound: Bound; outcome: Outcome; answer: Answer }) {
  const names = secretNames(FIRST_USE.secrets);
  const badge = answer === "once" ? "Allowed once" : answer === "deny" ? "Declined" : DECISION[outcome.result];
  return (
    <ol aria-label="Decision layers" className="divide-y divide-border border-y border-border">
      {trace.map(({ layer, text, decisive }) => {
        const bounded = layer.layer === bound.by.layer && (bound.locked || outcome.offers.some((offer) => !offer.available));
        return (
          <li
            key={layer.layer}
            className={cn(
              "grid min-h-14 grid-cols-[3.5rem_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5 px-3 py-3",
              decisive && "bg-muted",
            )}
          >
            <span className="text-xs text-muted-foreground">{LAYER_ROLE[layer.layer]}</span>
            <span className={cn("flex min-w-0 items-center gap-1.5 text-sm font-medium wrap-anywhere", !decisive && "text-muted-foreground")}>
              {bounded ? <Lock aria-label={`Limit set by ${bound.by.name}`} className="size-3.5 shrink-0" strokeWidth={1.5} /> : null}
              {layer.name}
            </span>
            {decisive ? <span className="shrink-0 text-xs font-medium">{badge}</span> : <span />}
            <p className="col-start-2 col-span-2 text-xs leading-5 text-muted-foreground">
              {text.split(names).map((part, index) => (
                <span key={index}>{index > 0 ? <code className="font-mono">{names}</code> : null}{part}</span>
              ))}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function Dials({ member, bound, outcome }: { member: Member; bound: Bound; outcome: Outcome }) {
  const firstName = member.name.split(" ")[0];
  const memberHint = bound.dial === "pre_approved" && outcome.result === "auto"
    ? `${bound.by.name} allows this without asking`
    : `Default for ${firstName}`;
  return (
    <div className="flex flex-col gap-5">
      <Stage label="Organization dial" hint={`Set by ${bound.by.name}`}>
        <ol className="grid grid-cols-1 gap-px border-y border-border bg-border sm:grid-cols-5">
          {DIALS.map((dial) => {
            const active = dial === bound.dial;
            return (
              <li key={dial} aria-current={active ? "true" : undefined} className={cn("min-w-0 px-3 py-3", active ? "bg-muted" : "bg-background")}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-sm font-medium">
                  <span>{DIAL_SHORT[dial]}</span>
                  {active ? <span className="shrink-0 text-xs font-normal text-muted-foreground">In effect</span> : null}
                </div>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{DIAL_EXPLAIN[dial]}</p>
              </li>
            );
          })}
        </ol>
      </Stage>
      <Stage label="Member dial" hint={memberHint}>
        <ol className="grid grid-cols-1 gap-px border-y border-border bg-border sm:grid-cols-3">
          {MEMBER_DIALS.map((dial) => {
            const locked = !outcome.offers.some((offer) => offer.scope === SCOPE_BY_DIAL[dial] && offer.available);
            const owner = bound.by.name;
            const reason = bound.dial === "blocked" ? `${owner} blocks this.` : outcome.offers.find((offer) => offer.scope === SCOPE_BY_DIAL[dial])?.lockedReason;
            const active = dial === member.dial;
            return (
              <li key={dial} aria-current={active ? "true" : undefined} className={cn("min-w-0 px-3 py-3", active ? "bg-muted" : "bg-background")}>
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-sm font-medium">
                  <span className={cn(locked && "text-muted-foreground")}>{MEMBER_DIAL_LABEL[dial]}</span>
                  {active ? <span className="shrink-0 text-xs font-normal text-muted-foreground">Your choice</span> : null}
                </div>
                {locked ? (
                  <p className="mt-1 flex items-start gap-1.5 text-xs leading-5 text-muted-foreground">
                    <Lock aria-hidden="true" className="mt-1 size-3 shrink-0" strokeWidth={1.5} />
                    <span>{reason}</span>
                  </p>
                ) : (
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{MEMBER_DIAL_EXPLAIN[dial]}</p>
                )}
              </li>
            );
          })}
        </ol>
      </Stage>
    </div>
  );
}

function ConceptLayers() {
  const [policyName, setPolicyName] = useState<PolicyName>("balanced");
  const [memberName, setMemberName] = useState<MemberName>("maya");
  const [answer, setAnswer] = useState<Answer>(null);
  const policy = POLICIES[policyName];
  const member: Member = MEMBERS[memberName];
  const use = FIRST_USE;
  const bound = orgBound(policy, member, use);
  const chat = answer === "chat" ? { ...CHAT, grants: [...CHAT.grants, ...grantFor(use, "chat", CHAT)] } : CHAT;
  const answeringMember = answer === "workspace" ? { ...member, grants: [...member.grants, ...grantFor(use, "workspace", CHAT)] } : member;
  const outcome = resolve({ policy, member: answeringMember, chat, use });
  const trace = completeTrace(policy, member, bound, outcome, answer);
  const pending = outcome.result === "ask" && answer === null;
  const approved = answer !== null && answer !== "deny";
  const ran = approved || outcome.result === "auto";

  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-2">
          <PolicyTabs value={policyName} onChange={(next) => { setPolicyName(next); setAnswer(null); }} />
          <MemberTabs value={memberName} onChange={(next) => { setMemberName(next); setAnswer(null); }} />
        </div>
        <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" disabled={answer === null} onClick={() => setAnswer(null)}>Reset</Button>
      </div>
      <div className="grid min-w-0 items-start gap-6 min-[1040px]:grid-cols-[minmax(0,1fr)_minmax(0,1.65fr)]">
        <Stage label="Who decides" hint="Outer to inner" className="gap-3">
          <DecisionLayers trace={trace} bound={bound} outcome={outcome} answer={answer} />
        </Stage>
        <Stage label="In chat" hint={member.name} className="gap-3">
          <ChatFrame
            height={440}
            dock={pending ? <SecretUseCard use={use} outcome={outcome} onAnswer={setAnswer} /> : undefined}
          >
            <UserTurn>Summarize my Freestyle VMs.</UserTurn>
            <AgentTurn>
              <Step icon="file" label="Wrote the VM summary script" />
              <div aria-live="polite">
                {outcome.result === "blocked" ? <UseReceipt use={use} state="blocked" by={outcome.by} />
                  : answer === "deny" ? <UseReceipt use={use} state="declined" by={YOU} />
                  : approved ? <UseReceipt use={use} state="approved" by={YOU} scope={answer} time="1s" />
                  : outcome.result === "auto" ? <UseReceipt use={use} state="used" by={outcome.by} time="1s" />
                  : null}
                {ran ? <p className="mt-2">You have three Freestyle VMs: two are running and one is stopped.</p>
                  : answer === "deny" ? <p className="mt-2">I didn’t check your Freestyle VMs.</p>
                  : null}
              </div>
            </AgentTurn>
          </ChatFrame>
        </Stage>
      </div>
      <Dials member={member} bound={bound} outcome={outcome} />
      <Notes items={[
        "Outer layers set the bounds — they can tighten access (block or require asking) or loosen it (allow trusted keys without asking).",
        "Unless an outer rule is locked, inner layers choose freely inside those bounds and can always be stricter.",
        "When someone belongs to more than one team, the stricter team rule wins.",
      ]} />
    </>
  );
}

export default defineCase({
  id: "concept-layers",
  group: "Concept",
  title: "The four layers",
  summary: "Four layers decide whether an agent can use a secret: outer layers set bounds, and inner layers choose freely inside them.",
  built: true,
  Component: ConceptLayers,
});
