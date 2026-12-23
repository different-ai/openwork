/** @jsxImportSource react */
import { useMemo } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { unwrap } from "@/app/lib/opencode";
import { createClientV2, type SessionContextUsage } from "@/app/lib/opencode-v2-adapter";
import { useSessionActivityStore } from "../status/session-activity-store";
import { sessionContextKey, sessionHistoryCredential } from "../sync/session-sync";

const categoryNames: Record<string, string> = {
  baseline: "System instructions", chat: "Conversation", compaction: "Earlier summary",
  files: "Files", shell: "Shell", codemode: "Code execution", cm_catalog: "Tool definitions",
  mcp: "MCP tools", media: "Media", reasoning: "Reasoning", agents: "Subagents",
  agents_global: "Global instructions", agents_local: "Project instructions", skills: "Skills", notices: "Notices",
};

function ContextWindow({ usage }: { usage: SessionContextUsage }) {
  const { measured, limit, compactionTrigger } = usage.window;
  const used = measured || usage.estimatedTotal;
  const percent = limit > 0 && used > 0 ? 100 * used / limit : null;
  return <>
    <div className="flex items-center justify-between gap-2 text-dls-text">
      <span>{used > 0 ? <>
        {used.toLocaleString()}{limit > 0 ? ` / ${limit.toLocaleString()}` : ""} tokens
      </> : "Waiting for the first measurement"}</span>
      {percent !== null && <strong>{percent.toFixed(1)}%</strong>}
    </div>
    {percent !== null && <Progress aria-label="Context used" value={Math.min(100, percent)} className="[&_[data-slot=progress-track]]:h-1.5" />}
    <div className="flex flex-wrap justify-between gap-x-2">
      <span>{measured > 0 ? "Last measured input" : "Estimated input"}</span>
      <span>{usage.compactionCount.toLocaleString()} {usage.compactionCount === 1 ? "compaction" : "compactions"}</span>
    </div>
    {compactionTrigger ? <div className="flex justify-between gap-2">
      <span>Auto threshold (if enabled)</span><span>{compactionTrigger.toLocaleString()} tokens</span>
    </div> : null}
  </>;
}

function ContextBreakdown({ usage }: { usage: SessionContextUsage }) {
  const categories = usage.buckets.filter(bucket => bucket.tokens > 0).sort((a, b) => b.tokens - a.tokens);
  if (!categories.length) return null;
  return <div className="border-t border-dls-border pt-1">
    <div className="flex justify-between py-1"><span>Largest sources</span><span>Est. tokens</span></div>
    {categories.map(bucket => {
      const row = <>
        <span className="truncate">{categoryNames[bucket.id] ?? bucket.id.replaceAll("_", " ")}</span>
        <span className="ml-auto tabular-nums">{bucket.tokens.toLocaleString()}</span>
      </>;
      return bucket.items.length ? <Collapsible key={bucket.id}>
        <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group h-6 w-full justify-start gap-1 rounded-sm px-0 text-[11px] font-normal text-dls-text" />}>
          <ChevronRight className="size-3 transition-transform group-data-panel-open:rotate-90" />{row}
        </CollapsibleTrigger>
        <CollapsibleContent>
          {bucket.items.slice(0, 3).map((item, index) => (
            <div key={index} className="flex justify-between gap-2 py-0.5 pl-4">
              <span className="min-w-0 break-all">{item.label}</span>
              <span className="tabular-nums">{item.tokens.toLocaleString()}</span>
            </div>
          ))}
        </CollapsibleContent>
      </Collapsible> : <div key={bucket.id} className="flex h-6 items-center gap-1 pl-4 text-dls-text">{row}</div>;
    })}
    <div className="pt-1">Estimates may differ from measured input.</div>
  </div>;
}

export function DebugContext(props: {
  baseUrl: string;
  token: string;
  workspaceRoot: string;
  workspaceId: string;
  sessionId: string;
  status: string;
  messageCount: number;
}) {
  const { baseUrl, token, workspaceRoot, workspaceId, sessionId, status, messageCount } = props;
  const client = useMemo(() => createClientV2(baseUrl, workspaceRoot, { token }), [baseUrl, token, workspaceRoot]);
  const compacting = useSessionActivityStore(state => state.recordsByWorkspaceId[workspaceId]?.[sessionId]?.compacting);
  const outcome = useSessionActivityStore(state => state.recordsByWorkspaceId[workspaceId]?.[sessionId]?.compactionOutcome);
  const busy = status !== "idle";
  const compact = useMutation({
    mutationFn: (_previousCount: number) => client.session.summarize({ sessionID: sessionId }).then(unwrap),
    retry: false,
    onMutate: () => useSessionActivityStore.getState().setCompacting(workspaceId, sessionId, false),
  });
  const waitingForEvent = (updatedAt: number, count?: number) => compact.isSuccess && !outcome
    && count === compact.variables && updatedAt < compact.submittedAt + 30_000;
  const usage = useQuery({
    queryKey: [...sessionContextKey(workspaceId, sessionId), baseUrl, sessionHistoryCredential(token), busy],
    queryFn: ({ signal }) => client.sessionContextUsage({ sessionID: sessionId }, { signal }).then(unwrap),
    retry: false,
    gcTime: 0,
    refetchInterval: ({ state }) => busy || compacting || waitingForEvent(state.dataUpdatedAt, state.data?.compactionCount) ? 5_000 : false,
  });

  if (usage.isPending) return <div className="py-2" role="status">Checking context…</div>;
  if (usage.isError) return <div className="flex items-center justify-between gap-2 py-2">
    <span role="alert">Context usage is unavailable for this session.</span>
    <Button variant="outline" size="sm" onClick={() => void usage.refetch()}>Retry</Button>
  </div>;
  const pending = compact.isPending || compacting || waitingForEvent(usage.dataUpdatedAt, usage.data.compactionCount);
  const confirmed = compact.isSuccess && usage.data.compactionCount > compact.variables;
  return <div className="space-y-1.5 py-1.5 text-[11px] tabular-nums">
    <ContextWindow usage={usage.data} />
    <div className="flex items-center justify-between gap-2 pb-0.5">
      <span role="status" aria-live="polite">
        {compacting ? "Summarizing older messages…" : pending ? "Requesting compaction…"
          : outcome === "failed" || compact.isError ? "Compaction failed. Try again."
          : busy ? "Wait for the current turn to finish."
          : !messageCount ? "Start a conversation first."
          : outcome === "completed" || confirmed ? "Compaction complete."
          : compact.isSuccess ? "No confirmation received."
          : "Summarize older messages."}
      </span>
      <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-[11px]"
        disabled={busy || !messageCount || pending} onClick={() => compact.mutate(usage.data.compactionCount)}>
        {pending ? "Compacting…" : "Compact now"}
      </Button>
    </div>
    <ContextBreakdown usage={usage.data} />
  </div>;
}
