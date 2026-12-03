"use client";

import Link from "next/link";
import { ChevronRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { linearIssueUrlSchema } from "../linear-issue-url";
import { DenBadge } from "../../../app/(den)/_components/ui/badge";
import { DenButton } from "../../../app/(den)/_components/ui/button";
import { DenCard } from "../../../app/(den)/_components/ui/card";
import { DenNotice } from "../../../app/(den)/_components/ui/notice";
import { DenPageHeader } from "../../../app/(den)/_components/ui/page-header";
import { DenSelect } from "../../../app/(den)/_components/ui/select";
import { sendAdmin } from "../admin-request";
import { AdminAccessScreen } from "../admin-access-screen";
import { useAdminReport } from "../use-admin-report";
import { HarnessFeedbackSettings } from "./harness-feedback-settings";
import { formatCount } from "../free-auto-usage/format";

const PATH = "/v1/admin/harness-feedback";
const surface = z.enum(["tool", "instructions", "skill", "connector", "environment", "other"]);
const report = z.object({
  id: z.string(), organizationId: z.string(), surface, tool: z.string().nullable(), errorCode: z.string().nullable(),
  state: z.enum(["pending", "classified", "rejected", "needs_review"]), createdAt: z.iso.datetime(),
});
const group = z.object({
  id: z.string(), organizationId: z.string(), title: z.string(), categoryLabel: z.string().nullish(), theme: z.string().nullish(), themeLabel: z.string().nullish(), surface, tool: z.string().nullable(),
  linearIssueIdentifier: z.string().nullish(), linearIssueUrl: linearIssueUrlSchema,
  reportCount: z.number(), firstSeenAt: z.iso.datetime(), lastSeenAt: z.iso.datetime(), notifyState: z.enum(["pending", "delivered", "failed"]),
});
const inbox = z.object({
  summary: z.object({ groups: z.number(), reports: z.number(), ungrouped: z.number(), pending: z.number() }),
  groups: z.array(group), themes: z.array(z.object({ theme: z.string(), label: z.string(), count: z.number() })).default([]), ungroupedReports: z.array(report),
});
const detail = z.object({ reports: z.array(report.extend({ symptom: z.string(), workaround: z.string().nullable() })) });
const parseInbox = (input: unknown) => inbox.safeParse(input).data ?? null;
const parseDetail = (input: unknown) => detail.safeParse(input).data ?? null;

const surfaces: Record<z.infer<typeof surface>, string> = {
  tool: "Tool", instructions: "Instructions", skill: "Skill", connector: "Connection", environment: "Environment", other: "Other",
};
const states: Record<z.infer<typeof report>["state"], string> = {
  pending: "Awaiting classification", classified: "Classified", rejected: "Not a harness issue", needs_review: "Needs review",
};
const notifications: Record<z.infer<typeof group>["notifyState"], string> = {
  pending: "Waiting to send", delivered: "Sent to Slack", failed: "Couldn’t send",
};

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
function DateTime({ value }: { value: string }) {
  return <time dateTime={value}>{dateFormat.format(new Date(value))}</time>;
}

function Organization({ id }: { id: string }) {
  return <Link href={`/admin/organizations/${encodeURIComponent(id)}`} className="break-all font-mono underline underline-offset-2">{id}</Link>;
}

function ReportMetadata({ item }: { item: z.infer<typeof report> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-600">
      <DenBadge tone={item.state === "needs_review" ? "warning" : "neutral"}>{states[item.state]}</DenBadge>
      <span>{surfaces[item.surface]}</span>
      {item.tool ? <code className="break-all">{item.tool}</code> : null}
      {item.errorCode ? <span>Error: <code className="break-all">{item.errorCode}</code></span> : null}
      <DateTime value={item.createdAt} />
    </div>
  );
}

function ReportDetails({ path, revision, groupCount }: { path: string; revision: number; groupCount?: number }) {
  const [retry, setRetry] = useState(0);
  const result = useAdminReport(path, parseDetail, revision + retry);
  if (result.status === "loading" && !result.data) return <div role="status" aria-label="Loading reports" className="h-16 animate-pulse rounded-md bg-gray-100 motion-reduce:animate-none" />;
  if (result.status !== "loading" && result.status !== "ready") return <DenNotice message={<span>{result.message} <button type="button" className="underline underline-offset-2" onClick={() => setRetry((value) => value + 1)}>Try again</button></span>} />;
  const reports = result.data?.reports ?? [];
  return reports.length ? (
    <>
      {groupCount !== undefined && groupCount > reports.length ? <p className="text-sm text-gray-600">Showing the latest {formatCount(reports.length)} reports.</p> : null}
      <ul className="divide-y divide-gray-100">
        {reports.map((entry) => (
          <li key={entry.id} className="flex flex-col gap-2 py-3 text-sm">
            {groupCount !== undefined ? <ReportMetadata item={entry} /> : null}
            <p className="whitespace-pre-wrap break-words">{entry.symptom}</p>
            {entry.workaround ? <p className="whitespace-pre-wrap break-words"><span className="font-medium">Workaround:</span> {entry.workaround}</p> : null}
          </li>
        ))}
      </ul>
    </>
  ) : <p className="text-sm text-gray-600">No reports found.</p>;
}

function DisclosureRow({ summary, children, initiallyOpen = false }: { summary: React.ReactNode; children: (open: boolean) => React.ReactNode; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <details className="group py-3" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-500 [&::-webkit-details-marker]:hidden">
        <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-gray-500 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
        {summary}
      </summary>
      {children(open)}
    </details>
  );
}

function GroupRow({ item, revision, selected, refresh, refreshing }: { item: z.infer<typeof group>; revision: number; selected: boolean; refresh: () => void; refreshing: boolean }) {
  const path = `${PATH}/${encodeURIComponent(item.organizationId)}/${encodeURIComponent(item.id)}`;
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const { notifyState } = item;

  async function retry() {
    setError(undefined);
    setSending(true);
    try {
      const result = await sendAdmin(`${path}/retry`, "POST");
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setConfirm(false);
      refresh();
    } catch {
      setError("Couldn’t check whether the retry was queued. Refresh the list before trying again.");
      setConfirm(false);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="border-t border-gray-100">
      <div className="flex flex-wrap items-start justify-between gap-x-3 [&>details]:min-w-0 [&>details]:flex-1">
        <DisclosureRow initiallyOpen={selected} summary={<>
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-words text-sm font-medium">{item.title}</span>
            {item.themeLabel ? <DenBadge>{item.themeLabel}</DenBadge> : null}
            {item.categoryLabel ? <DenBadge>{item.categoryLabel}</DenBadge> : null}
          </span>
          <span className="shrink-0 text-sm text-gray-600">{formatCount(item.reportCount)} {item.reportCount === 1 ? "report" : "reports"}</span>
          <DenBadge tone={notifyState === "failed" ? "warning" : "neutral"}>{notifyState === "delivered" && item.linearIssueIdentifier ? "Sent to Linear" : notifications[notifyState]}</DenBadge>
        </>}>
          {(open) => open ? <>
            <div className="ml-6 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-600">
              <Organization id={item.organizationId} />
              <span>{surfaces[item.surface]}</span>
              {item.tool ? <code className="break-all">{item.tool}</code> : null}
              <span>First seen <DateTime value={item.firstSeenAt} /></span>
              <span>Last seen <DateTime value={item.lastSeenAt} /></span>
            </div>
            <div className="ml-6 mt-3"><ReportDetails path={path} revision={revision} groupCount={item.reportCount} /></div>
          </> : null}
        </DisclosureRow>
        {item.linearIssueUrl && item.linearIssueIdentifier ? <a className="mt-3 shrink-0 text-sm underline underline-offset-2"
          href={item.linearIssueUrl} target="_blank" rel="noreferrer" aria-label={`Open ${item.linearIssueIdentifier} in Linear`}>{item.linearIssueIdentifier}</a> : null}
        {notifyState === "failed" && !confirm ? <DenButton className="my-1.5" size="sm" variant="secondary" disabled={refreshing} onClick={() => setConfirm(true)}>Retry notification</DenButton> : null}
      </div>
      {notifyState === "failed" && confirm ? (
        <div className="ml-6 space-y-2 pb-3 text-sm" role="group" aria-label="Confirm notification retry">
          <p>Retry sending this issue to its configured destination? If a previous Slack post went through, retrying it could create a duplicate.</p>
          <div className="flex flex-wrap gap-2">
            <DenButton size="sm" variant="secondary" loading={sending} onClick={() => void retry()}>Retry notification</DenButton>
            <DenButton size="sm" variant="ghost" disabled={sending} onClick={() => setConfirm(false)}>Cancel</DenButton>
          </div>
        </div>
      ) : null}
      {error ? <DenNotice message={error} /> : null}
    </div>
  );
}

function UngroupedReportRow({ item, revision }: { item: z.infer<typeof report>; revision: number }) {
  return (
    <li>
      <DisclosureRow summary={<ReportMetadata item={item} />}>
        {(open) => open ? (
          <div className="ml-6 mt-2 text-sm">
            <Organization id={item.organizationId} />
            <ReportDetails path={`${PATH}/reports/${encodeURIComponent(item.organizationId)}/${encodeURIComponent(item.id)}`} revision={revision} />
          </div>
        ) : null}
      </DisclosureRow>
    </li>
  );
}

export function HarnessFeedbackPage({ selectedGroup }: { selectedGroup?: string }) {
  const [revision, setRevision] = useState(0);
  const [theme, setTheme] = useState("");
  const [reclassifying, setReclassifying] = useState(false);
  const [reclassifyError, setReclassifyError] = useState<string>();
  const refresh = () => setRevision((value) => value + 1);
  const query = new URLSearchParams();
  if (selectedGroup) query.set("group", selectedGroup);
  if (theme) query.set("theme", theme);
  const result = useAdminReport(query.size ? `${PATH}?${query}` : PATH, parseInbox, revision);

  async function reclassify() {
    setReclassifyError(undefined);
    setReclassifying(true);
    try {
      const response = await sendAdmin(`${PATH}/reclassify`, "POST");
      if (!response.ok) {
        setReclassifyError(response.message);
        return;
      }
      refresh();
    } catch {
      setReclassifyError("Couldn’t check whether reports were queued. Refresh the list before trying again.");
    } finally {
      setReclassifying(false);
    }
  }

  if (result.status === "signed-out" || result.status === "forbidden" || (result.status === "error" && !result.data)) {
    return <AdminAccessScreen state={result.status} message={result.message} onRetry={refresh} />;
  }
  const data = result.data;
  const issues = data?.groups.filter((item) => !theme || item.theme === theme) ?? [];
  const issueCount = theme ? data?.themes.find((item) => item.theme === theme)?.count ?? 0 : data?.summary.groups ?? 0;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <DenPageHeader title="Harness feedback" size="compact" />
        <DenButton size="sm" variant="secondary" icon={RefreshCw} loading={result.status === "loading"} onClick={refresh}>Refresh</DenButton>
      </div>
      <HarnessFeedbackSettings revision={revision} refresh={refresh} />
      {result.status === "error" ? <DenNotice message="Couldn't refresh feedback. The last loaded results are still shown." /> : null}
      {!data ? <div role="status" aria-label="Loading feedback" className="h-48 animate-pulse rounded-lg bg-gray-100 motion-reduce:animate-none" /> : (
        <>
          <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {[["Reports", data.summary.reports], ["Issues", data.summary.groups], ["Ungrouped", data.summary.ungrouped], ["Awaiting classification", data.summary.pending]].map(([label, count]) => (
              <div className="flex gap-2" key={label}><dt className="text-gray-600">{label}</dt><dd className="font-medium tabular-nums">{formatCount(Number(count))}</dd></div>
            ))}
          </dl>
          {selectedGroup && !theme && result.status === "ready" && !data.groups.some((item) => item.id === selectedGroup) ? <DenNotice message="The linked issue is no longer available." /> : null}
          {data.summary.reports === 0 && data.summary.groups === 0 ? (
            <DenCard><p role="status" className="text-sm text-gray-600">No harness feedback yet. Reports from agents in approved organizations will appear here.</p></DenCard>
          ) : (
            <>
              <DenCard className="!rounded-lg">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">Issues</h2>
                  <DenSelect aria-label="Filter by theme" size="sm" value={theme} onChange={(event) => setTheme(event.target.value)}>
                    <option value="">All themes ({formatCount(data.summary.groups)})</option>
                    {data.themes.map((item) => <option key={item.theme} value={item.theme}>{item.label} ({formatCount(item.count)})</option>)}
                  </DenSelect>
                </div>
                {result.status === "ready" && issueCount > issues.length ? <p className="mb-3 text-sm text-muted-foreground">Showing {formatCount(issues.length)} of {formatCount(issueCount)} issues.</p> : null}
                {issues.length ? issues.map((item) => <GroupRow key={`${item.id}:${item.id === selectedGroup}`} item={item} revision={revision} selected={item.id === selectedGroup} refresh={refresh} refreshing={result.status === "loading"} />)
                  : result.status === "loading" ? <div role="status" aria-label="Loading issues" className="h-12 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />
                  : <p className="text-sm text-muted-foreground">{theme ? "No issues in this theme." : "No issues yet."}</p>}
              </DenCard>
              <DenCard className="!rounded-lg">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold">Ungrouped reports</h2>
                  {data.ungroupedReports.some((item) => item.state === "needs_review") ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span id="harness-feedback-reclassify-description" className="text-sm text-muted-foreground">Sends reports that need review back through classification.</span>
                      <DenButton size="sm" variant="secondary" aria-describedby="harness-feedback-reclassify-description"
                        loading={reclassifying} disabled={result.status === "loading"} onClick={() => void reclassify()}>Classify again</DenButton>
                    </div>
                  ) : null}
                </div>
                {reclassifyError ? <DenNotice presentation="inline" message={reclassifyError} /> : null}
                {data.summary.ungrouped > data.ungroupedReports.length ? <p className="mb-3 text-sm text-gray-600">Showing {formatCount(data.ungroupedReports.length)} ungrouped reports, with reports that need review first.</p> : null}
                {data.ungroupedReports.length ? (
                  <ul className="divide-y divide-gray-100">
                    {data.ungroupedReports.map((item) => <UngroupedReportRow key={item.id} item={item} revision={revision} />)}
                  </ul>
                ) : <p className="text-sm text-gray-600">No ungrouped reports.</p>}
              </DenCard>
            </>
          )}
        </>
      )}
    </div>
  );
}
