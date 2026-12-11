"use client";

import { Lock } from "lucide-react";
import { useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenInput } from "../../../(den)/_components/ui/input";
import { DenTable, type DenTableColumn } from "../../../(den)/_components/ui/table";
import { SavedUndoLine } from "../../../(den)/dashboard/_components/scoped-setting";
import { defineCase } from "../case";
import { Notes, Stage, StateTabs } from "../_kit/case-layout";
import { DenFrame } from "../_kit/den-frame";
import {
  CHAT, DIAL_LABEL, FIRST_USE, MEMBERS, PLACES, POLICIES, SECRETS,
  grantPlace, host, line, orgBound, placeAction, resolve, secretNames,
  type Member, type OrgPolicy, type Outcome, type Rule, type Use,
} from "../model";

type Request = {
  member: Member;
  use: Use;
  policy: "trusting" | "locked";
  when: string;
};

const requests: Request[] = [
  { member: MEMBERS.sam, use: FIRST_USE, policy: "trusting", when: "12 min ago" },
  { member: MEMBERS.maya, use: FIRST_USE, policy: "locked", when: "48 min ago" },
  { member: MEMBERS.omar, use: { secrets: [SECRETS.payroll], place: PLACES.payrollPage }, policy: "trusting", when: "2 hr ago" },
  { member: MEMBERS.priya, use: { secrets: [SECRETS.github], place: PLACES.listVms }, policy: "trusting", when: "Yesterday" },
];

type Answer = { kind: "team" | "member" } | { kind: "keep"; reason: string };
type Answers = Partial<Record<string, Answer>>;

const approvedDial = "pre_approved";
const quiet = "text-[var(--dls-text-secondary)]";
const hairline = "border-[var(--dls-border)]";

function check(request: Request, policy: OrgPolicy = POLICIES[request.policy]) {
  return resolve({ policy, member: request.member, chat: CHAT, use: request.use });
}

function routeFor(request: Request, teamId: string) {
  const { member, use } = request;
  const rule: Rule = {
    id: `access-request-${member.id}`,
    secret: secretNames(use.secrets),
    place: use.place.kind === "program" ? `program:${line(use.place.command)}`
      : use.place.kind === "page" ? `page:${host(use.place.url)}` : grantPlace(use.place),
    dial: approvedDial,
  };
  return { teamId, rule };
}

type Route = ReturnType<typeof routeFor>;

function withRoutes(policy: OrgPolicy, routes: Route[]): OrgPolicy {
  return {
    ...policy,
    teams: policy.teams.map((team) => ({
      ...team,
      rules: [...team.rules, ...routes.filter(({ teamId }) => teamId === team.id).map(({ rule }) => rule)],
    })),
  };
}

function teamFor(request: Request) {
  const policy = POLICIES[request.policy];
  const bound = orgBound(policy, request.member, request.use);
  return policy.teams.find((team) => team.name === bound.by.name)
    ?? policy.teams.find((team) => request.member.teamIds.includes(team.id));
}

function policyFor(request: Request, answers: Answers): OrgPolicy {
  const routes = requests.flatMap((entry) => {
    const answer = answers[entry.member.id];
    const team = teamFor(entry);
    if (!team || entry.policy !== request.policy) return [];
    return answer?.kind === "team" || (answer?.kind === "member" && entry.member.id === request.member.id)
      ? [routeFor(entry, team.id)] : [];
  });
  return withRoutes(POLICIES[request.policy], routes);
}

function answerLabel(request: Request, answer: Answer) {
  if (answer.kind === "team") return `Allowed for ${teamFor(request)?.name} by you, just now`;
  if (answer.kind === "member") return `Allowed for ${request.member.name} for 7 days by you, just now`;
  return `${check(request).result === "blocked" ? "Kept blocked" : "Kept asking"} by you, just now`;
}

function ruleLabel(request: Request) {
  const { result, by } = check(request);
  return `${by.name} ${result === "blocked" ? "blocks this" : "asks every time"}`;
}

function desktopLine(outcome: Outcome, answer?: Answer) {
  if (outcome.result === "auto") {
    return answer?.kind === "member"
      ? "Runs without asking. The receipt notes an admin allowed this route for 7 days."
      : `Runs without asking. The receipt says “${outcome.summary}”`;
  }
  const state = outcome.result === "blocked"
    ? `${outcome.summary} The private value was not used.`
    : `Asks before use. ${outcome.summary}`;
  return answer?.kind === "keep" ? `${state} Admin’s note: “${answer.reason}”` : state;
}

function previewOutcomeLabel(outcome: Outcome, firstName: string) {
  if (outcome.result === "auto") return "Runs without asking";
  if (outcome.result === "blocked") return "Blocked";
  return `Asks ${firstName}`;
}

function AccessRequestCase() {
  const [view, setView] = useState<"queue" | "empty">("queue");
  const [selected, setSelected] = useState(requests[0]);
  const [answers, setAnswers] = useState<Answers>({});
  const [draft, setDraft] = useState<{ reason: string } | null>(null);

  const choose = (request: Request) => {
    setSelected(request);
    setDraft(null);
  };
  const update = (request: Request, answer?: Answer) => {
    setAnswers((current) => ({ ...current, [request.member.id]: answer }));
    setDraft(null);
  };

  const { member, use } = selected;
  const firstName = member.name.split(" ")[0];
  const team = teamFor(selected);
  const answer = answers[member.id];
  const initial = check(selected);
  const bound = orgBound(POLICIES[selected.policy], member, use);
  const result = check(selected, policyFor(selected, answers));
  const canAllow = !!team && check(selected, withRoutes(policyFor(selected, answers), [routeFor(selected, team.id)])).result === "auto";
  const blocked = initial.result === "blocked";
  const keepLabel = blocked ? "Keep blocked" : "Keep asking";
  const waiting = requests.filter((request) => !answers[request.member.id]).length;
  const columns: DenTableColumn<Request>[] = [
    { key: "member", header: "Member", width: "17%", render: (request) => (
      <DenButton
        variant="ghost"
        size="inline"
        aria-pressed={selected === request}
        aria-label={`Review request from ${request.member.name}`}
        onClick={() => choose(request)}
        className="!static !h-auto justify-start whitespace-nowrap px-0! font-medium text-[var(--dls-text-primary)]! after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[var(--dls-accent)]"
      >
        {request.member.name}
      </DenButton>
    ) },
    { key: "request", header: "Tried to use", width: "37%", render: (request) => {
      const names = secretNames(request.use.secrets);
      return (
        <>
          <code className={names.includes("_") ? "whitespace-nowrap font-mono text-[12px]" : "whitespace-nowrap font-sans text-[13px] font-medium"}>{names}</code>
          <span className={`block text-[12px] ${quiet}`}>To {placeAction(request.use.place)}</span>
        </>
      );
    } },
    { key: "rule", header: "Rule at the time", width: "32%", render: (request) => (
      <span className={`inline-flex items-center gap-1.5 ${quiet}`}>
        {check(request).result === "blocked" || orgBound(POLICIES[request.policy], request.member, request.use).locked
          ? <Lock className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" /> : null}
        {ruleLabel(request)}
      </span>
    ) },
    { key: "when", header: "Requested", width: "14%", align: "right", render: (request) => <span className={`whitespace-nowrap ${quiet}`}>{request.when}</span> },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <StateTabs label="Queue state" value={view} onChange={setView} options={[{ value: "queue", label: "With requests" }, { value: "empty", label: "Empty" }]} />
      <Stage label="Proposed">
        <DenFrame scope="everyone" tab="Access requests" crumbs={["Members", "Private values", "Access requests"]}>
          {view === "empty" ? (
            <p className={`border-y ${hairline} py-5 text-[13px] ${quiet}`}>No requests. Members ask from the blocked line in their chat.</p>
          ) : (
            <>
              <h2 className="mb-2 text-[13px] font-medium">{waiting === 0 ? "All answered" : `${waiting} awaiting an answer`}</h2>
              <div className="border-y border-[var(--dls-border)]">
                <DenTable
                  rows={requests}
                  columns={columns}
                  getRowKey={({ member }) => member.id}
                  density="compact"
                  cellAlign="middle"
                  rowClassName="relative hover:bg-[var(--dls-hover)] has-[[aria-pressed=true]]:bg-[var(--dls-hover)]"
                  renderRowDetail={(request) => {
                    const reply = answers[request.member.id];
                    return reply ? <SavedUndoLine message={answerLabel(request, reply)} onUndo={() => update(request)} /> : null;
                  }}
                />
              </div>
              <section aria-label="Selected request" className="mt-5 min-w-0">
                <h2 className="text-[16px] font-semibold leading-6 tracking-tight">
                  {member.name} tried to use{" "}
                  <code className={secretNames(use.secrets).includes("_") ? "whitespace-nowrap font-mono text-[14px]" : "font-sans text-[16px]"}>
                    {secretNames(use.secrets)}
                  </code>{" "}
                  to {placeAction(use.place)}.
                </h2>
                <p className={`mt-1 flex items-start gap-1.5 text-[13px] ${quiet}`}>
                  {blocked || bound.locked ? <Lock className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" /> : null}
                  <span>{ruleLabel(selected)}.{bound.rule?.note ? ` ${bound.rule.note}` : ""}{!canAllow && bound.locked ? " Only an organization policy change can allow this route." : ""}</span>
                </p>
                {answer ? (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[13px]">
                    <p className={quiet}>
                      {answer.kind === "keep"
                        ? `${blocked ? "Kept blocked" : "Kept asking"}. Sent reason to ${firstName}: “${answer.reason}”`
                        : answer.kind === "team"
                          ? `Route added for ${team?.name}: ${DIAL_LABEL[approvedDial]} when using this private value to ${placeAction(use.place)}.`
                          : `Exception for ${firstName}, for 7 days: ${DIAL_LABEL[approvedDial]} when using this private value to ${placeAction(use.place)}.`}
                    </p>
                    <DenButton variant="ghost" size="xs" onClick={() => update(selected)}>Undo</DenButton>
                  </div>
                ) : draft ? (
                  <form className="mt-3 flex max-w-xl flex-col gap-2" onSubmit={(event) => {
                    event.preventDefault();
                    if (draft.reason.trim()) update(selected, { kind: "keep", reason: draft.reason.trim() });
                  }}>
                    <label className="text-[13px] font-medium" htmlFor="access-request-reason">Reason for {firstName}</label>
                    <DenInput id="access-request-reason" autoFocus value={draft.reason} maxLength={160} required
                      onChange={(event) => setDraft({ reason: event.target.value })} />
                    <div className="flex flex-wrap gap-2">
                      <DenButton type="submit" size="sm" disabled={!draft.reason.trim()}>Send reason</DenButton>
                      <DenButton variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</DenButton>
                    </div>
                  </form>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-2" aria-label="Answer request" role="group">
                    <DenButton size="sm" disabled={!canAllow} icon={!canAllow ? Lock : undefined} onClick={() => update(selected, { kind: "team" })}>
                      Allow this route for {team?.name}
                    </DenButton>
                    <DenButton size="sm" variant="secondary" disabled={!canAllow} icon={!canAllow ? Lock : undefined} onClick={() => update(selected, { kind: "member" })}>
                      Allow for {firstName} for 7 days
                    </DenButton>
                    <DenButton size="sm" variant={canAllow ? "ghost" : "secondary"} onClick={() => setDraft({ reason: bound.rule?.note ?? `${ruleLabel(selected)}.` })}>
                      {keepLabel}
                    </DenButton>
                  </div>
                )}
                <div aria-live="polite" className="mt-4 flex items-start gap-2 rounded-lg bg-[var(--dls-sidebar)] px-3 py-2.5 text-[13px]">
                  {result.result === "blocked" ? <Lock className={`mt-0.5 size-3.5 shrink-0 ${quiet}`} strokeWidth={1.5} aria-hidden="true" /> : null}
                  <div className="min-w-0">
                    <span className="font-medium text-[var(--dls-text-primary)]">In {firstName}’s chat: {previewOutcomeLabel(result, firstName)}</span>
                    <p className={`mt-0.5 text-[12px] leading-4 ${quiet} [overflow-wrap:anywhere]`}>{desktopLine(result, answer)}</p>
                  </div>
                </div>
              </section>
            </>
          )}
        </DenFrame>
      </Stage>
      <Notes items={[
        "Members can ask for access from the line that blocked them in chat.",
        "Admins answer in one queue: change a team rule, make a time-limited exception, or send a reason without changing access.",
        "An organization lock still holds. Each answer can be undone in place.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-access-request",
  group: "Check",
  title: "Members ask for access",
  summary: "A blocked member requests a change; an admin answers from one queue.",
  built: true,
  Component: AccessRequestCase,
});
