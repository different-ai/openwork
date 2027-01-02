"use client";

import { Lock } from "lucide-react";
import { useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { Notes, Stage } from "../_kit/case-layout";
import { PolicyDialRow } from "../_kit/policy-dial";
import { TryRequest } from "../_kit/try-request";
import { defineCase } from "../case";
import {
  CHAT, DIAL_LABEL, FIRST_USE, MEMBER_DIAL_LABEL, MEMBERS, POLICIES, SECRETS, TEAMS,
  orgBound, resolve, type Dial, type OrgPolicy,
} from "../model";

const maya = MEMBERS.maya;
const mayaAsks = { ...maya, askAnyway: [SECRETS.freestyle.id] };
const engineering = POLICIES.open.teams.find(({ id }) => id === TEAMS.engineering) ?? { id: TEAMS.engineering, name: "Engineering", rules: [] };
const engineeringDial = "pre_approved";
const programRule = { secret: "*", place: "programs" };
const pairLayout = "grid min-w-0 gap-x-6 gap-y-4 md:grid-cols-2";

type Example = {
  id: string;
  focus: "member" | "team" | "card";
  initialDial: Dial;
  initiallyLocked?: boolean;
};

function LockExample({ id, focus, initialDial, initiallyLocked = false }: Example) {
  const [dial, setDial] = useState(initialDial);
  const [locked, setLocked] = useState(initiallyLocked);
  const memberKey = focus === "card" ? "priya" : "maya";
  const member = MEMBERS[memberKey];
  const firstName = member.name.split(" ")[0];
  const policy: OrgPolicy = {
    name: POLICIES.open.name,
    everyone: [{ ...programRule, id: "everyone-programs", dial, locked }],
    teams: focus === "team" ? [{
      ...engineering,
      rules: [{ ...programRule, id: "engineering-programs", dial: engineeringDial }],
    }] : [],
  };
  const request = { policy, member, chat: CHAT, use: FIRST_USE };
  const bound = orgBound(policy, member, FIRST_USE);
  const outcome = resolve(request);
  const everyone = `Everyone at ${policy.name}`;
  let detail: string;
  let showLock = false;

  if (focus === "member") {
    const optIn = resolve({ ...request, member: mayaAsks });
    showLock = optIn.result === "auto" || optIn.result === "blocked";
    detail = optIn.result === "blocked"
      ? `${firstName} cannot choose to be asked about a blocked use.`
      : optIn.result === "auto"
        ? `Runs without asking ${firstName}, even if she chooses to be asked. ${optIn.by.name} locked “${DIAL_LABEL[bound.dial]}”.`
        : optIn.by.layer === "member"
          ? `If ${firstName} chooses to be asked, OpenWork asks before running.`
          : `Asks ${firstName} before every use, with or without her preference.`;
  } else if (focus === "team") {
    showLock = bound.by.layer !== "team";
    detail = bound.by.layer !== "team"
      ? `${engineering.name} set “${DIAL_LABEL[engineeringDial]}”, but ${bound.by.name} locked “${DIAL_LABEL[bound.dial]}”.`
      : bound.dial === dial
        ? `${engineering.name} also uses “${DIAL_LABEL[bound.dial]}”.`
        : `${engineering.name} loosens “${DIAL_LABEL[dial]}” to “${DIAL_LABEL[bound.dial]}” for its members.`;
  } else {
    const suggested = outcome.offers.find((offer) => offer.scope === outcome.suggested);
    const remember = outcome.offers.find((offer) => offer.scope === "workspace");
    showLock = outcome.result === "blocked" || (outcome.result === "ask" && !!remember?.lockedBy);
    detail = outcome.result === "blocked"
      ? `Blocked before ${firstName} is asked.`
      : outcome.result === "ask"
        ? `${firstName} prefers “${MEMBER_DIAL_LABEL[member.dial]}”. The prompt defaults to “${suggested?.label}”.${remember?.lockedBy ? ` ${remember.lockedBy.name} keeps “${remember.label}” locked.` : ""}`
        : `Runs without asking ${firstName}.`;
  }

  const stateLine = locked
    ? `${everyone} locks this bound — ${dial === "pre_approved" ? "members can’t opt into prompts." : "teams can’t make it looser."}`
    : focus === "card"
      ? `${everyone} sets the default — members choose inside this bound.`
      : `${everyone} sets an open default — ${dial === "pre_approved" ? "members can still choose to be asked." : "teams can loosen it."}`;

  return (
    <div className="min-w-0 border-t border-[var(--dls-border)] pb-2" role="group" aria-label={`${DIAL_LABEL[initialDial]}, starts ${initiallyLocked ? "locked" : "unlocked"}`}>
      <PolicyDialRow
        label="Give private values to programs"
        state={stateLine}
        value={dial}
        onChange={(next) => { if (next !== null) setDial(next); }}
        locked={locked}
        onLockedChange={setLocked}
        testId={`admin-lock-${id}`}
      />
      <div className="flex flex-col gap-1 [overflow-wrap:anywhere]">
        <TryRequest policy={policy} defaultMember={memberKey} compact />
        <p aria-live="polite" className="flex items-start gap-1.5 text-[12px] leading-5 text-[var(--dls-text-secondary)]">
          {showLock ? <Lock className="mt-1 size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" /> : null}
          <span>{detail}</span>
        </p>
      </div>
    </div>
  );
}

function AdminLock() {
  const [revision, setRevision] = useState(0);

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Stage
        label="Member chooses to be asked"
        hint={<DenButton variant="ghost" size="xs" onClick={() => setRevision((current) => current + 1)}>Replay case</DenButton>}
      >
        <div key={revision} className={pairLayout}>
          <LockExample id="member-open" focus="member" initialDial="pre_approved" />
          <LockExample id="member-locked" focus="member" initialDial="pre_approved" initiallyLocked />
        </div>
      </Stage>
      <Stage label="Team chooses to ask less often">
        <div key={revision} className={pairLayout}>
          <LockExample id="team-open" focus="team" initialDial="ask_every_time" />
          <LockExample id="team-locked" focus="team" initialDial="ask_every_time" initiallyLocked />
        </div>
      </Stage>
      <Stage label="Member prefers to remember approvals">
        <LockExample key={revision} id="one-chat" focus="card" initialDial="member_chat" />
      </Stage>
      <Notes items={[
        "Everyone sets the default. A team can ask less often when that default is unlocked.",
        "A lock holds the rule in either direction: it can stop a team from asking less, or stop a member from asking more.",
        "A one-chat limit leaves longer approvals visible but locked, even when a member prefers to remember.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-lock",
  group: "Rules",
  title: "Lock or leave open",
  summary: "What a lock on a rule means for the layers under it.",
  built: true,
  Component: AdminLock,
});
