"use client";

import { useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";
import { PublicPart } from "@openwork/ui/modules";
import { Copy, Lock, Search } from "lucide-react";
import { useId, useState } from "react";
import { z } from "zod";
import { DenButton } from "../../../_components/ui/button";
import { SECTION_TITLE_CLASS } from "../../../_components/ui/dashboard-styles";
import { DenInput } from "../../../_components/ui/input";
import { DenNotice } from "../../../_components/ui/notice";
import { DenSkeleton } from "../../../_components/ui/skeleton";
import { requestJson } from "../../../_lib/den-flow";
import { ORG_SCOPE_HEADER } from "../../../_lib/org-scope";
import { humanizeIdentifier, serviceName } from "../../_components/workflow-plain-language";

const runSchema = z.object({
  id: z.string(),
  status: z.enum(["succeeded", "failed"]),
  toolNames: z.array(z.string()),
  durationMs: z.number().int(),
  finishedAt: z.iso.datetime(),
});
const pageSchema = z.object({ runs: z.array(runSchema), nextCursor: z.string().nullable() });
const muted = "text-[color:var(--dls-text-secondary)]";

class ToolActivityUnavailable extends Error {}

function useToolActivity(orgId: string, memberId: string, search: string) {
  type Page = z.infer<typeof pageSchema>;
  return useInfiniteQuery<Page, Error, InfiniteData<Page>, string[], string | null>({
    queryKey: ["member-tool-activity", orgId, memberId, search],
    initialPageParam: null,
    getNextPageParam: (page) => page.nextCursor,
    gcTime: 0,
    retry: false,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams({ limit: "20" });
      if (search) params.set("q", search);
      if (pageParam) params.set("cursor", pageParam);
      const { response, payload } = await requestJson(`/v1/tool-activity/me?${params}`, {
        method: "GET", headers: { [ORG_SCOPE_HEADER]: orgId }, cache: "no-store", signal,
      }, 15_000);
      if ([401, 403, 404].includes(response.status)) throw new ToolActivityUnavailable();
      const page = pageSchema.safeParse(payload);
      if (!response.ok || !page.success) throw new Error("Couldn’t load your tool activity.");
      return page.data;
    },
  });
}

function toolLabel(name: string) {
  const separator = name.indexOf(".");
  if (separator < 0) return humanizeIdentifier(name);
  return `${humanizeIdentifier(name.slice(separator + 1))} (${serviceName(name.slice(0, separator))})`;
}

function ToolRunRow({ run }: { run: z.infer<typeof runSchema> }) {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const labels = [...new Set(run.toolNames.map(toolLabel))];
  const title = labels.length ? labels.slice(0, 2).join(", ") : "No tools recorded";
  const more = labels.length - 2;
  const duration = run.durationMs < 1000 ? `${run.durationMs} ms` : `${(run.durationMs / 1000).toFixed(1)} s`;
  return (
    <li className="grid grid-cols-[auto_1fr_auto] items-center gap-x-4 gap-y-1 border-b border-[var(--den-list-line)] py-2.5 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_6rem_4rem_auto]" data-testid="my-tool-run">
      <div className="col-span-full min-w-0 sm:col-span-1">
        {more > 0 ? <details className="break-words text-[13px] text-[color:var(--dls-text-primary)]">
          <summary className="cursor-pointer font-medium">{title} +{more} more</summary>
          <ul className="list-disc ps-5">{labels.slice(2).map((label) => <li key={label}>{label}</li>)}</ul>
        </details> : <p className="break-words text-[13px] font-medium text-[color:var(--dls-text-primary)]">{title}</p>}
        <time className={`text-[12px] ${muted}`} dateTime={run.finishedAt}>{new Date(run.finishedAt).toLocaleString()}</time>
      </div>
      <span className={`text-[12px] ${run.status === "failed" ? "text-[var(--ow-danger)]" : muted}`}>{run.status === "failed" ? "Failed" : "Completed"}</span>
      <span className={`text-[12px] tabular-nums ${muted}`}>{duration}</span>
      <div>
        <DenButton type="button" variant="ghost" size="compact" icon={Copy} aria-label={`Copy run reference for ${title}`} onClick={async () => {
          try {
            await navigator.clipboard.writeText(run.id);
            setCopy("copied");
          } catch {
            setCopy("failed");
          }
        }}>{copy === "copied" ? "Reference copied" : "Copy reference"}</DenButton>
        <span role="status" className={copy === "failed" ? `block text-[12px] ${muted}` : "sr-only"}>{copy === "copied" ? "Reference copied" : copy === "failed" ? "Couldn’t copy. Try again." : null}</span>
      </div>
    </li>
  );
}

export function ToolActivityHistory({ orgId, memberId }: { orgId: string; memberId: string }) {
  const titleId = useId();
  const [draft, setDraft] = useState("");
  const [search, setSearch] = useState("");
  const history = useToolActivity(orgId, memberId, search);
  const unavailable = history.error instanceof ToolActivityUnavailable;
  const runs = history.data?.pages.flatMap((page) => page.runs) ?? [];
  const searchField = (placeholder: string) => (
    <div className="min-w-44 flex-1 sm:max-w-sm">
      <DenInput type="search" aria-label="Search tool activity" placeholder={placeholder} icon={Search} maxLength={120}
        value={draft} disabled={unavailable} onChange={(event) => setDraft(event.target.value)} />
    </div>
  );
  return (
    <section className="min-w-0" aria-labelledby={titleId} data-testid="my-tool-activity">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <PublicPart path="dashboard.usage.personal.activity.heading" value={{ label: "Tool activity" }}>
          {({ label }) => <h2 className={SECTION_TITLE_CLASS} id={titleId}>{label}</h2>}
        </PublicPart>
        <span className={`text-[12px] ${muted}`}>Past 30 days</span>
      </div>
      <PublicPart path="dashboard.usage.personal.activity.search" value={{ placeholder: "Tool, status, or run reference", disabled: unavailable }}>
        {({ placeholder }) => <form role="search" aria-label="Tool activity" className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim() === search) void history.refetch();
          else setSearch(draft.trim());
        }}>
          {searchField(placeholder)}
          <DenButton type="submit" variant="secondary" disabled={unavailable}>Search</DenButton>
          {search || draft ? <DenButton type="button" variant="ghost" disabled={unavailable} onClick={() => { setDraft(""); setSearch(""); }}>Clear search</DenButton> : null}
        </form>}
      </PublicPart>
      <div className="mt-2 min-w-0" aria-busy={history.isPending}>
        {unavailable ? <DenNotice presentation="inline" tone="neutral" icon={Lock} message="Tool activity isn’t available. Check your workspace access or ask your admin." />
          : history.isPending ? <PublicPart path="dashboard.usage.personal.activity.loading" value={{ label: "Loading tool activity" }}>
            {({ label }) => <div role="status" aria-label={label} className="grid gap-3 py-3"><DenSkeleton className="h-8 w-full" /><DenSkeleton className="h-8 w-full" /></div>}
          </PublicPart>
            : <>
              {runs.length > 0 ? <ul aria-label="Tool runs">{runs.map((run) => <ToolRunRow key={run.id} run={run} />)}</ul> : null}
              {history.isError ? <DenNotice presentation="inline" tone="error"
                message={history.isFetchNextPageError ? "Couldn’t load more tool runs." : runs.length ? `Couldn’t refresh. Last checked ${new Date(history.dataUpdatedAt).toLocaleString()}.` : "Couldn’t load your tool activity."}
                action={<DenButton size="compact" variant="secondary" disabled={history.isFetching} onClick={() => { if (history.isFetchNextPageError) void history.fetchNextPage(); else void history.refetch(); }}>Try again</DenButton>} />
                : runs.length === 0 ? <p role="status" className={`py-3 text-[13px] ${muted}`}>{search ? "No matching tool runs. Try another search." : "No tool runs in the past 30 days."}</p> : null}
              {history.hasNextPage && !history.isFetchNextPageError ? (
                <PublicPart path="dashboard.usage.personal.activity.older" value={{ label: "Show older runs", disabled: history.isFetching }}>
                  {({ label }) => <DenButton type="button" className="mt-2" variant="secondary" size="compact" disabled={history.isFetching} onClick={() => void history.fetchNextPage()}>{label}</DenButton>}
                </PublicPart>
              ) : null}
            </>}
      </div>
    </section>
  );
}
