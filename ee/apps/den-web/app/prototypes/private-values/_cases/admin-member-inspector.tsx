"use client";

import { Lock } from "lucide-react";
import { useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenTable } from "../../../(den)/_components/ui/table";
import { MemberTabs, Notes, Stage, type MemberName } from "../_kit/case-layout";
import { DenFrame } from "../_kit/den-frame";
import { defineCase } from "../case";
import {
  CHAT, DIAL_SHORT, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS,
  grantFor, orgBound, placeAction, placeName, resolve, type Bound, type Dial, type Grant, type LayerRef, type Member, type Secret, type Use,
} from "../model";

const policy = POLICIES.trusting;
const secondary = "text-[var(--dls-text-secondary)]";
const githubProgram = { secrets: [SECRETS.github], place: PLACES.deploy };
const geminiProgram = { secrets: [SECRETS.gemini], place: PLACES.summarize };
const payrollFill = { secrets: [SECRETS.payroll], place: PLACES.payrollPage };
const freestyleApi = { secrets: [SECRETS.freestyle], place: PLACES.freestyleApi };
const stripeApi = { secrets: [SECRETS.stripeLive], place: PLACES.stripeApi };
const routes: Use[] = [FIRST_USE, freestyleApi, githubProgram, geminiProgram, stripeApi, payrollFill];

const approvalExamples: Record<MemberName, Use[]> = {
  maya: [githubProgram, geminiProgram, payrollFill],
  omar: [payrollFill, githubProgram],
  priya: [githubProgram, freestyleApi, payrollFill],
  sam: [payrollFill, freestyleApi],
};
const approvalDates = [
  { iso: "2026-12-09", label: "Dec 9" },
  { iso: "2026-12-08", label: "Dec 8" },
  { iso: "2026-12-07", label: "Dec 7" },
];
function grantsFor(name: MemberName): Grant[] {
  return approvalExamples[name].flatMap((use, index) =>
    grantFor(use, "workspace", CHAT).map((grant) => ({ ...grant, at: approvalDates[index]?.iso })),
  );
}
const initialGrants: Record<MemberName, Grant[]> = {
  maya: grantsFor("maya"),
  omar: grantsFor("omar"),
  priya: grantsFor("priya"),
  sam: grantsFor("sam"),
};
const secretsById = new Map<string, Secret>(Object.values(SECRETS).map((secret) => [secret.id, secret]));

const auditExamples: Use[] = [
  freestyleApi, githubProgram, payrollFill, FIRST_USE, stripeApi,
  { secrets: [SECRETS.daytona], place: PLACES.freestyleApi },
  { secrets: [SECRETS.freestyle], place: PLACES.listVms },
  { secrets: [SECRETS.daytona], place: PLACES.summarize },
  { secrets: [SECRETS.freestyle], place: PLACES.unknownApi },
  { secrets: [SECRETS.accessToken], place: PLACES.freestyleApi },
  { secrets: [SECRETS.gemini], place: PLACES.unknownApi },
  { secrets: [SECRETS.github], place: PLACES.unknownApi },
  { secrets: [SECRETS.freestyle], place: PLACES.freestyleApi },
];
const auditTimes = ["10:42 AM", "10:31 AM", "10:25 AM", "10:17 AM", "10:06 AM", "9:54 AM", "9:39 AM", "9:21 AM"];

function layerName(layer: LayerRef, member: Member) {
  return layer.layer === "member" ? member.name : layer.name;
}

function plainDial(dial: Dial) {
  return dial === "pre_approved" ? "Runs without asking" : DIAL_SHORT[dial];
}

function overriddenTeams(member: Member, use: Use, bound: Bound) {
  if (member.teamIds.length < 2 || bound.by.layer !== "team") return [];
  return policy.teams
    .filter((team) => member.teamIds.includes(team.id) && team.name !== bound.by.name)
    .flatMap((team) => {
      const single = orgBound(policy, { ...member, teamIds: [team.id] }, use);
      return single.by.layer === "team" && single.by.name === team.name
        ? [{ name: team.name, dial: single.dial }]
        : [];
    });
}

function recentUses(name: MemberName) {
  const member: Member = { ...MEMBERS[name], grants: initialGrants[name] };
  return auditExamples.flatMap((use, index) => {
    const result = resolve({ policy, member, chat: CHAT, use });
    if (result.result === "auto") {
      return [{ use, index, allowedBy: layerName(result.by, member), approval: result.by.layer === "member" ? "Standing approval" : "Allowed by rule" }];
    }
    if (result.result === "ask" && result.offers.some((offer) => offer.scope === "once" && offer.available)) {
      return [{ use, index, allowedBy: member.name, approval: "Allowed once" }];
    }
    return [];
  }).slice(0, 8).map((entry, index) => ({ ...entry, time: auditTimes[index] }));
}

function SecretName({ name, muted = false }: { name: string; muted?: boolean }) {
  return (
    <span className={`${name.includes("_") ? "whitespace-nowrap font-mono text-[12px]" : ""} ${muted ? secondary : ""}`.trim()}>
      {name}
    </span>
  );
}

function MemberInspector() {
  const [name, setName] = useState<MemberName>("priya");
  const [grants, setGrants] = useState(() => initialGrants);
  const member: Member = { ...MEMBERS[name], grants: grants[name] };
  const firstName = member.name.split(" ")[0];
  const memberTeams = policy.teams.filter((team) => member.teamIds.includes(team.id));
  const teamsHint = memberTeams.length > 1
    ? `${memberTeams.map((team) => team.name).join(" and ")} (strictest rule wins)`
    : memberTeams[0]?.name;
  const history = recentUses(name);
  const effective = routes.map((use) => {
    const bound = orgBound(policy, member, use);
    return {
      use,
      bound,
      overridden: overriddenTeams(member, use, bound),
      outcome: resolve({ policy, member, chat: CHAT, use }),
    };
  });

  function setApprovalEnded(grant: Grant, ended: boolean) {
    setGrants((current) => ({
      ...current,
      [name]: ended ? current[name].filter(({ id }) => id !== grant.id) : [...current[name], grant],
    }));
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <div className="min-w-0 [&_[data-page-state]]:hidden">
        <DenFrame scope={{ team: member.name }} crumbs={["Members", member.name, "Private values"]}>
          <div className="flex min-w-0 flex-col gap-8">
            <MemberTabs value={name} onChange={setName} />

            <Stage label="In force" hint={teamsHint}>
              <div className="border-y border-[var(--dls-border)]" aria-live="polite">
                <DenTable rows={effective} getRowKey={({ use }) => `${use.secrets[0].id}-${placeName(use.place)}`} density="compact" columns={[
                  { key: "secret", header: "Private value", width: "26%", render: ({ use }) => <SecretName name={use.secrets[0].name} /> },
                  { key: "place", header: "Place", width: "28%", render: ({ use }) => <span className={secondary}>{use.place.kind === "program" ? "Programs" : placeName(use.place)}</span> },
                  { key: "outcome", header: "Deciding layer and rule", render: ({ bound, overridden, outcome }) => {
                    const isChatAsk = outcome.result === "ask" && outcome.by.layer === "chat";
                    const isStanding = outcome.result === "auto" && outcome.by.layer === "member";
                    const primaryText = isChatAsk
                      ? `Asks ${firstName} on first use`
                      : isStanding
                        ? `${member.name}: Standing approval`
                        : `${layerName(outcome.by, member)}: ${outcome.by.layer === bound.by.layer ? plainDial(bound.dial) : "Ask every time"}`;
                    const subline = overridden.length > 0
                      ? `Overrides ${overridden.map((entry) => `${entry.name} (${plainDial(entry.dial)})`).join(", ")}`
                      : isStanding
                        ? "Runs without asking"
                        : isChatAsk
                          ? `${bound.by.name}: ${plainDial(bound.dial)}`
                          : null;
                    const showLock = bound.locked || outcome.result === "blocked";
                    return (
                      <div>
                        <span className={`inline-flex items-baseline gap-1.5 font-medium ${outcome.result === "blocked" ? secondary : ""}`}>
                          {showLock ? <Lock className="relative top-0.5 size-3 shrink-0" strokeWidth={1.5} aria-label="Locked" /> : null}
                          <span>{primaryText}</span>
                        </span>
                        {subline ? <div className={`text-[12px] ${secondary}`}>{subline}</div> : null}
                      </div>
                    );
                  } },
                ]} />
              </div>
            </Stage>

            <Stage label="Their approvals" hint={`${member.grants.length} active`}>
              <div className="border-y border-[var(--dls-border)]">
                <DenTable rows={initialGrants[name]} getRowKey={({ id }) => id} density="compact" cellAlign="middle" columns={[
                  { key: "secret", header: "Private value", width: "26%", render: (grant) => {
                    const isEnded = !member.grants.some(({ id }) => id === grant.id);
                    return <SecretName name={secretsById.get(grant.secretId)?.name ?? "Private value"} muted={isEnded} />;
                  } },
                  { key: "place", header: "Place", width: "36%", render: (grant) => {
                    const use = approvalExamples[name].find((example) => grantFor(example, "workspace", CHAT).some(({ id }) => id === grant.id));
                    const bound = use ? orgBound(policy, member, use) : undefined;
                    const restriction = bound?.dial === "blocked" ? `Blocked by ${bound.by.name}`
                      : bound?.dial === "ask_every_time" ? `${bound.by.name} asks every time`
                      : bound?.dial === "member_chat" ? `${bound.by.name} allows at most one chat` : null;
                    return (
                      <div className={secondary}>
                        <span>{grant.place === "programs" ? "Programs in this workspace" : grant.place.replace(/^site:/, "")}</span>
                        {restriction ? <span className="flex items-center gap-1.5 text-[12px]"><Lock className="size-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />{restriction}</span> : null}
                      </div>
                    );
                  } },
                  { key: "since", header: "Since", width: "20%", render: (grant) => {
                    const isEnded = !member.grants.some(({ id }) => id === grant.id);
                    return <span aria-live="polite" className={`whitespace-nowrap ${secondary}`}>{isEnded ? "Ended just now" : <time dateTime={grant.at}>{approvalDates.find(({ iso }) => iso === grant.at)?.label}</time>}</span>;
                  } },
                  { key: "action", header: "", align: "right", render: (grant) => {
                    const isEnded = !member.grants.some(({ id }) => id === grant.id);
                    const secret = secretsById.get(grant.secretId)?.name ?? "private value";
                    const label = isEnded ? "Undo" : "End approval";
                    return (
                      <div className="flex justify-end">
                        <DenButton variant="ghost" size="inline" className="whitespace-nowrap hover:bg-[var(--dls-hover)]" aria-label={`${label} for ${secret}`} onClick={() => setApprovalEnded(grant, !isEnded)}>{label}</DenButton>
                      </div>
                    );
                  } },
                ]} />
              </div>
            </Stage>

            <Stage label="Recent uses" hint={`Last ${history.length} uses`}>
              <div className="border-y border-[var(--dls-border)]">
                <DenTable rows={history} getRowKey={({ index }) => String(index)} density="compact" columns={[
                  { key: "time", header: "Time today", width: "15%", render: ({ time }) => <span className={`whitespace-nowrap tabular-nums ${secondary}`}>{time}</span> },
                  { key: "use", header: "Use", width: "51%", render: ({ use }) => <><SecretName name={use.secrets[0].name} /><span className={secondary}> to {use.place === PLACES.deploy ? "deploy to staging" : placeAction(use.place)}</span></> },
                  { key: "allowed", header: "Allowed by", render: ({ allowedBy, approval }) => <>{allowedBy} <span className={secondary}>({approval.toLowerCase()})</span></> },
                ]} />
              </div>
            </Stage>
          </div>
        </DenFrame>
      </div>
      <Notes items={[
        "Admins see who allowed a use, never the value itself.",
        "When a member is on more than one team, the strictest team rule wins.",
        "Ending a standing approval makes the next use ask again, unless a rule already decides it.",
        "Past uses keep the decision that allowed them.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-member-inspector",
  group: "Check",
  title: "What one member's agent can use",
  summary: "A member's effective rules across their teams, and their own standing approvals.",
  built: true,
  Component: MemberInspector,
});
