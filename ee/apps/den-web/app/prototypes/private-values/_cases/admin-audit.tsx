"use client";

import { ChevronRight, Lock } from "lucide-react";
import { useState } from "react";

import { DenButton } from "../../../(den)/_components/ui/button";
import { DenSelect } from "../../../(den)/_components/ui/select";
import { DenTable, type DenTableColumn } from "../../../(den)/_components/ui/table";
import { DetailRows } from "../../../(den)/dashboard/_components/item-list";
import { Notes, Stage, type MemberName } from "../_kit/case-layout";
import { LayerTrace } from "../_kit/try-request";
import { defineCase } from "../case";
import { CHAT, DIAL_LABEL, MEMBERS, PLACES, POLICIES, SECRETS, grantFor, orgBound, placeName, resolve, type LayerId } from "../model";

const eventTypes = {
  "private_value.filled": { label: "Used", proposed: false },
  "private_value.fill_declined": { label: "Declined", proposed: false },
  "private_value.fill_refused": { label: "Blocked", proposed: false },
  "private_value.always_granted": { label: "Always allowed", proposed: false },
  "private_value.always_revoked": { label: "Standing approval removed", proposed: false },
  "private_value.rule_changed": { label: "Rule changed", proposed: true },
  "private_value.rule_locked": { label: "Rule locked", proposed: true },
  "private_value.allowed_by_rule": { label: "Allowed by rule", proposed: true },
  "private_value.chat_hands_off": { label: "Hands-off chat enabled", proposed: true },
  "private_value.access_requested": { label: "Access requested", proposed: true },
} as const;

type EventType = keyof typeof eventTypes;
type AuditEvent = {
  at: string;
  member: MemberName;
  event: EventType;
  secret: keyof typeof SECRETS;
  place: keyof typeof PLACES;
  approval?: "workspace" | "chat";
};

const events: AuditEvent[] = [
  { at: "10:42", member: "maya", event: "private_value.allowed_by_rule", secret: "freestyle", place: "summarize" },
  { at: "10:38", member: "sam", event: "private_value.access_requested", secret: "freestyle", place: "listVms" },
  { at: "10:37", member: "sam", event: "private_value.fill_refused", secret: "freestyle", place: "listVms" },
  { at: "10:34", member: "omar", event: "private_value.filled", secret: "stripeLive", place: "stripeApi" },
  { at: "10:32", member: "maya", event: "private_value.allowed_by_rule", secret: "daytona", place: "listVms" },
  { at: "10:30", member: "maya", event: "private_value.fill_declined", secret: "freestyle", place: "unknownApi" },
  { at: "10:27", member: "maya", event: "private_value.chat_hands_off", secret: "freestyle", place: "unknownApi" },
  { at: "10:24", member: "priya", event: "private_value.filled", secret: "freestyle", place: "summarize" },
  { at: "10:19", member: "maya", event: "private_value.always_revoked", secret: "github", place: "summarize" },
  { at: "10:16", member: "maya", event: "private_value.filled", secret: "github", place: "summarize", approval: "workspace" },
  { at: "10:14", member: "maya", event: "private_value.always_granted", secret: "github", place: "summarize", approval: "workspace" },
  { at: "10:10", member: "sam", event: "private_value.filled", secret: "payroll", place: "payrollPage", approval: "chat" },
  { at: "10:06", member: "maya", event: "private_value.allowed_by_rule", secret: "freestyle", place: "freestyleApi" },
  { at: "10:03", member: "maya", event: "private_value.rule_changed", secret: "freestyle", place: "freestyleApi" },
  { at: "09:58", member: "maya", event: "private_value.rule_locked", secret: "stripeLive", place: "stripeApi" },
  { at: "09:55", member: "omar", event: "private_value.fill_declined", secret: "payroll", place: "payrollPage" },
];

const layerLabels: Record<LayerId, string> = { org: "Everyone", team: "A team", member: "The member", chat: "The chat" };
const secondary = "text-[var(--dls-text-secondary)]";
const policy = POLICIES.trusting;

function auditContext(row: AuditEvent) {
  const person = MEMBERS[row.member];
  const use = { secrets: [SECRETS[row.secret]], place: PLACES[row.place] };
  const member = { ...person, grants: row.approval === "workspace" ? grantFor(use, "workspace", CHAT) : person.grants };
  const chat = { ...CHAT, grants: row.approval === "chat" ? grantFor(use, "chat", CHAT) : CHAT.grants };
  const outcome = resolve({ policy, member, chat, use });
  const bound = orgBound(policy, member, use);
  const by = row.event === "private_value.chat_hands_off" ? { layer: "chat" as const, name: "This chat" }
    : row.event === "private_value.rule_changed" || row.event === "private_value.rule_locked" ? bound.by
      : row.event === "private_value.allowed_by_rule" || row.event === "private_value.fill_refused" || (row.event === "private_value.filled" && outcome.result === "auto") ? outcome.by
        : { layer: "member" as const, name: member.name };
  return { bound, by, outcome };
}

const auditRows = events.map((event) => ({ ...event, ...auditContext(event) }));
type AuditRow = (typeof auditRows)[number];

function AuditDetail({ row }: { row: AuditRow }) {
  const member = MEMBERS[row.member].name;
  const firstName = member.split(" ")[0];
  const eventMeta = eventTypes[row.event];
  const trace = row.outcome.trace.map((step) => ({
    ...step,
    layer: step.layer.layer === "member" ? { ...step.layer, name: member } : step.layer,
    text: step.text
      .replaceAll("asks you", `asks ${firstName}`)
      .replaceAll("by you", `by ${firstName}`)
      .replace(/^You chose/, `${firstName} chose`)
      .replace(/^You always allow/, `${firstName} always allows`)
      .replace(/^You allowed/, `${firstName} allowed`),
  }));
  const action = {
    "private_value.filled": row.approval === "workspace" ? "Ran using a standing approval." : row.approval === "chat" ? "Ran using an approval for this chat." : `${member} allowed this use once.`,
    "private_value.fill_declined": `${member} declined this use.`,
    "private_value.fill_refused": `${row.by.name} blocked this use.`,
    "private_value.always_granted": `${member} added a standing approval.`,
    "private_value.always_revoked": `${member} removed the standing approval.`,
    "private_value.rule_changed": `${row.by.name} changed this rule to “${DIAL_LABEL[row.bound.dial]}”.`,
    "private_value.rule_locked": `${row.by.name} locked this rule.`,
    "private_value.allowed_by_rule": `${row.by.name} allowed this use without asking.`,
    "private_value.chat_hands_off": `${member} turned on “Don’t ask in this chat”. A new site can still need approval.`,
    "private_value.access_requested": `${member} requested access after ${row.bound.by.name} blocked this use.`,
  }[row.event];

  return (
    <section id={`audit-detail-${row.at}`} aria-label={`${eventMeta.label} details`} className="max-w-2xl space-y-3 py-3">
      <p className="text-[13px] font-medium text-[var(--dls-text-primary)]">{action}</p>
      <DetailRows rows={[
        {
          label: "Event",
          value: (
            <span className="inline-flex flex-wrap items-baseline gap-x-2">
              <span>{eventMeta.label}</span>
              <code className={`font-mono text-[12px] ${secondary}`}>{row.event}</code>
              {eventMeta.proposed ? <span className={`text-[12px] ${secondary}`}>Proposed</span> : null}
            </span>
          ),
        },
        {
          label: "Rule in force",
          value: (
            <span className="inline-flex items-center gap-1.5">
              {row.bound.locked || row.bound.dial === "blocked" ? <Lock className="size-3 shrink-0" strokeWidth={1.5} aria-hidden /> : null}
              {row.bound.by.name}: {DIAL_LABEL[row.bound.dial]}
            </span>
          ),
        },
      ]} />
      <LayerTrace trace={trace} />
    </section>
  );
}

const emptyFilters = { member: "", event: "", by: "" };

function AdminAudit() {
  const [filters, setFilters] = useState(emptyFilters);
  const [expanded, setExpanded] = useState<string | null>(null);
  const active = Object.values(filters).some(Boolean);
  const rows = auditRows.filter((row) => (!filters.member || filters.member === row.member)
    && (!filters.event || filters.event === row.event) && (!filters.by || filters.by === row.by.layer));

  function filter(patch: Partial<typeof emptyFilters>) {
    setFilters((current) => ({ ...current, ...patch }));
    setExpanded(null);
  }

  const columns: DenTableColumn<AuditRow>[] = [
    { key: "time", header: "Time (UTC)", width: "9%", render: (row) => <time dateTime={`2026-12-10T${row.at}:00Z`} className={`whitespace-nowrap tabular-nums ${secondary}`}>{row.at}</time> },
    { key: "member", header: "Member", width: "12%", render: (row) => <span className="whitespace-nowrap">{MEMBERS[row.member].name}</span> },
    { key: "event", header: "Event", width: "28%", render: (row) => {
      const meta = eventTypes[row.event];
      return (
        <div className="min-w-0">
          <div className="flex items-baseline gap-x-2">
            <span className="whitespace-nowrap font-medium">{meta.label}</span>
            {meta.proposed ? <span className={`text-[11px] ${secondary}`}>New</span> : null}
          </div>
          <code className={`block whitespace-nowrap font-mono text-[11px] ${secondary}`}>{row.event}</code>
        </div>
      );
    } },
    { key: "secret", header: "Secret", width: "17%", render: (row) => {
      const name = SECRETS[row.secret].name;
      return <span className={name.includes("_") ? "whitespace-nowrap font-mono text-[12px]" : "whitespace-nowrap"}>{name}</span>;
    } },
    { key: "place", header: "Place", width: "16%", render: (row) => <span className="whitespace-nowrap font-mono text-[12px]">{placeName(PLACES[row.place])}</span> },
    { key: "by", header: "Decided by", width: "14%", render: (row) => <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${secondary}`}>
      {row.event === "private_value.fill_refused" || row.event === "private_value.rule_locked" ? <Lock className="size-3 shrink-0" strokeWidth={1.5} aria-hidden /> : null}
      {row.by.layer === "member" ? MEMBERS[row.member].name : row.by.name}
    </span> },
    { key: "details", header: "", width: "4%", align: "right", render: (row) => {
      const open = expanded === row.at;
      return <DenButton variant="ghost" size="inline" className="!static !h-auto cursor-pointer !text-[var(--dls-text-secondary)] after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-[var(--dls-accent)]"
        aria-label={`${open ? "Hide" : "Show"} details: ${eventTypes[row.event].label}, ${MEMBERS[row.member].name}, ${row.at}`}
        aria-expanded={open} aria-controls={open ? `audit-detail-${row.at}` : undefined} onClick={() => setExpanded(open ? null : row.at)}>
        <ChevronRight aria-hidden className={`size-4 shrink-0 transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} strokeWidth={1.5} />
      </DenButton>;
    } },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Stage label="Private value events" hint={<span role="status">{rows.length} {rows.length === 1 ? "event" : "events"}{active ? (rows.length === 1 ? " matches" : " match") : ", newest first"}</span>}>
        <div role="group" aria-label="Filter audit events" className="mb-2 flex flex-wrap items-center gap-2">
          <div className="w-40 max-w-full">
            <DenSelect size="sm" aria-label="Member" value={filters.member} onChange={(event) => filter({ member: event.target.value })}>
              <option value="">Any member</option>
              {Object.entries(MEMBERS).map(([key, member]) => <option key={key} value={key}>{member.name}</option>)}
            </DenSelect>
          </div>
          <div className="w-56 max-w-full">
            <DenSelect size="sm" aria-label="Event" value={filters.event} onChange={(event) => filter({ event: event.target.value })}>
              <option value="">Any event</option>
              {Object.entries(eventTypes).map(([key, entry]) => <option key={key} value={key}>{entry.label}</option>)}
            </DenSelect>
          </div>
          <div className="w-48 max-w-full">
            <DenSelect size="sm" aria-label="Decided by" value={filters.by} onChange={(event) => filter({ by: event.target.value })}>
              <option value="">Any deciding layer</option>
              {Object.entries(layerLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </DenSelect>
          </div>
          {active ? <DenButton variant="ghost" size="sm" onClick={() => filter(emptyFilters)}>Clear filters</DenButton> : null}
        </div>
        {rows.length ? <div className="[&_table]:w-full [&_table]:min-w-[880px] [&_table]:table-fixed">
          <DenTable density="compact" cellAlign="middle" columns={columns} rows={rows} getRowKey={(row) => row.at}
            rowClassName="relative hover:bg-[var(--dls-hover)] has-[[aria-expanded=true]]:bg-[var(--dls-hover)]"
            renderRowDetail={(row) => expanded === row.at ? <AuditDetail row={row} /> : null} />
        </div> : <p className={`border-t border-[var(--dls-border)] py-6 ${secondary}`}>No events match these filters.</p>}
      </Stage>
      <Notes items={[
        "Fewer prompts don’t mean fewer records. Uses that run without asking still reach the audit log.",
        "Allowed by rule is its own event and records which layer allowed the use.",
        "The log shows secret names and destinations, never secret values or command arguments.",
      ]} />
    </div>
  );
}

export default defineCase({
  id: "admin-audit",
  group: "Check",
  title: "Audit log",
  summary: "Every use, with the layer that allowed it, and every change to a rule.",
  built: true,
  Component: AdminAudit,
});
