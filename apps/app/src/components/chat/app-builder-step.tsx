import { useEffect, useRef, useState } from "react";
import { TrailingChevron } from "./activity-rail";
import { DotMatrixLoader } from "@/components/ui/dot-matrix-loader";
import { cn } from "@/lib/utils";
import { formatToolCallDuration } from "@/lib/tool-call-duration";
import { isToolPartInFlight } from "@/lib/tool-activity";
import { useOptionalMessageList } from "./message-list-provider";
import { useCurrentSessionActivityStatus } from "./current-tool-lifecycle-context";
import {
  appCreationProgress,
  appRead,
  isAppGuidePart,
  type AppCreationRun,
} from "@/react-app/domains/apps/app-creation-progress";
import { appBuilderResultFailed } from "@/react-app/domains/apps/built-mcp-app-model";
import { BuiltAppChatPreview } from "@/react-app/domains/apps/built-app-chat-preview";
import { TechnicalDetailsPanel } from "./capability-call-line";
import { openWorkAgentToolErrorText, toolErrorMessage } from "@/components/tools/error-attribution";
import { getArtifactCallSentence, isOpenWorkAgentTool } from "@/lib/capability-call";
import type { DynamicToolUIPart } from "ai";

export function appBuildProblem(part: DynamicToolUIPart): string | null {
  if (part.state !== "output-error" || !part.errorText.trim()) return null;
  const { code, message } = toolErrorMessage(part.errorText);
  if (code === "duplicate_plugin") return "An artifact with this name already exists";
  const safeError = isOpenWorkAgentTool(part.toolName) ? openWorkAgentToolErrorText(part.errorText) : { message, full: false };
  if (!safeError || safeError.full) return safeError?.message ?? null;
  const sentences = safeError.message.replace(/\s+/g, " ").trim().split(/(?<=\.)\s+/);
  const reason = sentences.find((sentence) => !/compilation failed|^error:/i.test(sentence)) ?? sentences[0] ?? "";
  return reason
    .replace(/^Generated MCP Apps cannot /i, "Can’t ")
    .replace(/\.$/, "")
    .slice(0, 120) || null;
}

type StageState = "done" | "active" | "failed" | "pending";
type Stage = { key: string; label: string; state: StageState; notes?: string[] };

function appCreationStages(
  run: AppCreationRun,
  progress: ReturnType<typeof appCreationProgress>,
  editing: boolean,
  fixedProblems: string[],
  latestProblem: string | null,
): Stage[] {
  const discoveries = run.discoveries ?? [];
  const searches = discoveries.filter((part) => /(?:^|_)search_capabilities$/.test(part.toolName));
  const query = Reflect.get(Object(searches.at(-1)?.input), "query");
  const build = progress.build;
  const built = Boolean(progress.app || progress.builtUnrecorded);
  const building = Boolean(build && build.state !== "input-streaming");
  const writing = progress.stage === "writing" || Boolean(build) || (run.script !== undefined && run.script.kind !== "prepare");
  const checking = Boolean(run.preparation) || run.script?.kind === "prepare"
    || (discoveries.length > 0 && !searches.some(isToolPartInFlight));
  const preparationFailed = Boolean(run.preparation && appBuilderResultFailed(run.preparation) && !progress.preparation);
  const current = built ? Infinity : building || progress.failed || progress.unavailable ? 3 : writing ? 2 : checking ? 1 : 0;
  const stateOf = (index: number, failed = false): StageState => index < current
    ? "done"
    : index > current ? "pending" : failed ? "failed" : "active";
  const buildFailed = progress.failed || progress.unavailable;
  const buildStage: Stage = {
    key: "build",
    state: stateOf(3, buildFailed),
    label: buildFailed
      ? progress.unavailable ? "Built, but the preview is unavailable" : `Couldn’t build${latestProblem ? `: ${latestProblem}` : " it"}`
      : current > 3 ? "Built and verified" : current === 3 ? "Building and verifying" : "Build and verify",
    ...(fixedProblems.length > 0 ? { notes: fixedProblems.map((problem) => `Fixed: ${problem}`) } : {}),
  };
  const readyStage: Stage = { key: "ready", state: built ? "done" : "pending", label: built ? "Ready" : "Open beside the chat" };

  if (editing) {
    const read = discoveries.map(appRead).find(Boolean);
    return [
      { key: "read", state: "done", label: read?.title ? `Read “${read.title}”` : "Read the App" },
      { key: "write", state: stateOf(2), label: current > 2 ? "Wrote the changes" : current === 2 ? "Writing the changes" : "Write the changes" },
      buildStage,
      readyStage,
    ];
  }
  const count = progress.preparation?.tools.length;
  return [
    {
      key: "find",
      state: stateOf(0),
      label: current > 0
        ? searches.length === 1 && typeof query === "string" && query
          ? `Searched your connections for “${query}”`
          : searches.length > 1 ? `Searched your connections ${searches.length} times`
            : discoveries.some(isAppGuidePart) ? "Read the build guide" : "Chose its tools"
        : current === 0 ? "Finding the right tools" : "Find the right tools",
    },
    {
      key: "check",
      state: stateOf(1, preparationFailed),
      label: preparationFailed
        ? "Couldn’t check the tools"
        : current > 1
          ? count === undefined ? "Tools ready" : count === 0 ? "No tools needed" : `Checked ${count} ${count === 1 ? "tool" : "tools"}`
          : current === 1 ? "Checking the tools" : "Check the tools",
    },
    { key: "write", state: stateOf(2), label: current > 2 ? "Wrote the App" : current === 2 ? "Writing the App" : "Write the App" },
    buildStage,
    readyStage,
  ];
}

export function AppBuilderStep({
  run,
  active,
  activity = null,
  startedAt = null,
  completedAt = null,
}: {
  run: AppCreationRun;
  active: boolean;
  startedAt?: number | null;
  completedAt?: number | null;
  activity?: string | null;
}) {
  const context = useOptionalMessageList();
  const sessionActivity = useCurrentSessionActivityStatus();
  const waiting = active && sessionActivity === "waiting";
  const progress = appCreationProgress(
    run,
    active &&
      !context?.syncDegraded &&
      !waiting,
  );
  const parts = [...(run.executions ?? []), ...(run.attempts ?? []), ...(run.discoveries ?? []), ...(run.preparation ? [run.preparation] : []), ...run.builds];
  const starts = parts.flatMap((part) =>
    typeof part.callProviderMetadata?.openwork?.toolStartedAt === "number"
      ? [part.callProviderMetadata.openwork.toolStartedAt]
      : [],
  );
  const ends = parts.flatMap((part) =>
    typeof part.callProviderMetadata?.openwork?.toolCompletedAt === "number"
      ? [part.callProviderMetadata.openwork.toolCompletedAt]
      : [],
  );
  const firstObservedAt = useRef(Date.now());
  const beganAt = run.startedAt ?? (starts.length ? Math.min(...starts) : startedAt ?? firstObservedAt.current);
  const [now, setNow] = useState(Date.now);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const fixedProblems = [...(run.attempts ?? []), ...run.builds.slice(0, -1)].flatMap((part) => {
    const problem = appBuildProblem(part);
    return problem ? [problem] : [];
  });
  const latestProblem = progress.build ? appBuildProblem(progress.build) : null;
  useEffect(() => {
    if (!progress.running) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(interval);
  }, [progress.running]);
  const terminal = progress.app || progress.builtUnrecorded || progress.failed || progress.unavailable;
  const endedAt = terminal ? (ends.length ? Math.max(...ends) : completedAt) : now;
  const elapsed = endedAt === null ? null : Math.max(0, endedAt - beganAt);
  const editing = Boolean(
    run.intent?.kind === "edit" ||
    run.script?.kind === "update" ||
    (progress.build && /(?:^|_)update_app$/.test(progress.build.toolName)),
  );
  const built = Boolean(progress.app || progress.builtUnrecorded);
  const title = progress.title ? ` “${progress.title}”` : "";
  const state = progress.builtUnrecorded
    ? "Open it from your Library"
    : progress.unavailable
      ? "Preview unavailable"
      : !progress.running && !built && !progress.failed && !progress.unavailable
      ? context?.syncDegraded ? "Reconnecting" : waiting ? "Waiting for your response" : "Paused"
      : null;
  const shownElapsed = elapsed !== null && (active || terminal || starts.length > 0) ? formatToolCallDuration(elapsed) : null;

  const stages = built ? [] : appCreationStages(run, progress, editing, fixedProblems, latestProblem);
  const details = detailsOpen ? (
    <div className="mt-2 flex flex-col gap-2">
      {parts.map((part) => (
        <TechnicalDetailsPanel key={part.toolCallId} part={part} />
      ))}
    </div>
  ) : null;

  const currentStage = stages.find((stage) => stage.state === "failed")
    ?? stages.find((stage) => stage.state === "active");
  const read = run.intent?.kind === "edit" ? run.intent.part : undefined;
  const call = progress.build ?? run.preparation ?? read;
  const callSentence = call ? getArtifactCallSentence(call, progress.title) : null;
  const failedPart = [progress.build, run.preparation, run.script?.part, read].find(
    (part) => part && appBuilderResultFailed(part),
  );
  const failed = progress.failed || failedPart === call && call?.state === "output-error";
  const artifactSentence = failed && call === failedPart && callSentence?.failure ? callSentence.failure
    : callSentence && (built || call?.state === "output-available" && call !== progress.build) ? callSentence.past
    : callSentence && progress.running && call && isToolPartInFlight(call) ? callSentence.present
    : built ? `${editing ? "Updated" : "Created"} artifact${title}`
    : progress.title ?? (editing ? "Artifact changes" : "Artifact");
  const problem = failedPart ? appBuildProblem(failedPart) : null;
  const stageLabel = currentStage?.key === "write"
    ? editing ? "Writing the changes" : "Writing the artifact"
    : currentStage?.key === "build" ? "Building the artifact"
    : currentStage?.key === "check" ? "Checking the connections"
    : "Finding the right connections";
  const failureDetail = problem ?? (failedPart?.state === "output-denied" ? "Permission was denied" : null);
  const subtitle = failed
    ? failureDetail?.endsWith(".") ? failureDetail : `${failureDetail ? `${failureDetail}. ` : ""}Review details before retrying.`
    : progress.unavailable ? "Couldn’t open the preview. Review details."
    : progress.builtUnrecorded ? "Open it from your Library"
    : built ? null
    : state === "Reconnecting" ? "Reconnecting — progress will resume when connected"
    : state === "Waiting for your response" ? "Waiting for your response — review the request in chat"
    : state === "Paused" ? "Paused — send a message to continue"
    : stageLabel;
  return (
    <section
      className="group/step w-full min-w-0"
      data-app-builder-step
      data-active-work={progress.running ? "" : undefined}
      data-artifact-progress
      data-app-creation-stage={progress.stage}
      aria-label={artifactSentence}
    >
      <div className="flex min-h-7 min-w-0 items-center gap-3 text-sm">
        <button type="button" className="flex min-w-0 cursor-pointer items-center gap-1.5 text-start text-muted-foreground transition-colors hover:text-foreground" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(!detailsOpen)}>
          {progress.running && <DotMatrixLoader label="Working" aria-hidden="true" className="size-3 text-muted-foreground" />}
          <span className="min-w-0 wrap-anywhere">
            <span className="text-foreground">{artifactSentence}</span>
            {subtitle && <span key={subtitle} data-app-builder-activity className={cn("ms-2 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200", progress.running && "ow-text-shimmer")}>{subtitle}</span>}
          </span>
          {progress.running && shownElapsed && <span role="timer" aria-live="off" className="shrink-0 tabular-nums text-muted-foreground/80" data-app-builder-elapsed data-app-builder-live-timer="">{shownElapsed}</span>}
          <TrailingChevron open={detailsOpen} />
        </button>
        {progress.app && progress.build ? <BuiltAppChatPreview part={progress.build} compact /> : null}
      </div>
      {detailsOpen ? (
        <div className="mt-2 min-w-0 space-y-2 border-s border-foreground/10 ps-4 text-sm text-muted-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
          <ol className="flex list-none flex-col gap-2" aria-label={`Stages of ${artifactSentence}`} data-app-builder-checklist>
            {appCreationStages(run, progress, editing, fixedProblems, latestProblem).map((stage) => (
              <li key={stage.key} className="min-w-0 wrap-anywhere" data-checklist-state={stage.state}>
                <span className={stage.state === "active" || stage.state === "failed" ? "text-foreground" : undefined}>{stage.state === "pending" ? "Next: " : ""}{stage.label}</span>
                {stage.notes?.map((note) => <span key={note} className="block">{note}</span>)}
                {stage.state === "active" && progress.running && activity ? <span className="block truncate">{activity}</span> : null}
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap items-baseline gap-x-3">
            {!progress.running && shownElapsed && <span className="tabular-nums" data-app-builder-elapsed>{shownElapsed}</span>}
            {details && <details className="min-w-0 flex-1"><summary className="w-fit cursor-pointer list-none underline decoration-foreground/20 underline-offset-4 [&::-webkit-details-marker]:hidden">Technical details</summary>{details}</details>}
          </div>
        </div>
      ) : null}
    </section>
  );
}
