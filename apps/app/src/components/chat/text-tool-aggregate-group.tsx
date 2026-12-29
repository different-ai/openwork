"use client"

import { defaultToolResults, PublicPart } from "@openwork/ui/modules"
import { Fragment, useState } from "react"

import { RAIL_LINE, RAIL_ROW, RailMeta, TextSentenceLine, TrailingChevron } from "@/components/chat/activity-rail"
import { useCurrentToolLifecycleResolver } from "@/components/chat/current-tool-lifecycle-context"
import { SandboxGroupTag, SandboxToolTag, toolRanInSandbox, useSandboxToolStep } from "@/components/chat/current-tool-lifecycle-context"
import { ReasoningBlock } from "@/components/chat/reasoning-block"
import { TextCommandCard, TextDiffCard, TextDiffStats, TextTechnicalDetails } from "@/components/chat/text-activity-details"
import { ImageStrip, ImageThumbnail } from "@/components/ui/image-strip"
import { MediaViewer } from "@/components/ui/media-viewer"
import { t } from "@/i18n"
import { isBashToolPart, isEditToolPart, isWriteToolPart } from "@/lib/build-in-tools"
import { textDiffStats, textGroupDiffStats, textGroupSummary, textStepSentence, type TextStepStatus } from "@/lib/text-activity"
import { getToolAggregateLifecycle, getToolFamily, readImagesOf, type AggregateThought, type AnyToolPart } from "@/lib/tool-aggregate"
import { isToolPartInFlight } from "@/lib/tool-activity"
import { cn } from "@/lib/utils"
import { useWorkbenchDisclosure } from "@/react-app/domains/session/chat/workbench-ui-state"

const ROW_CAP = 8

type TextAggregateRow = { part: AnyToolPart; index: number; repeat: number }

function settledStatus(part: AnyToolPart): "running" | "failed" | "done" {
  if (isToolPartInFlight(part)) return "running"
  if (part.state === "output-error" || part.state === "output-denied") return "failed"
  return "done"
}

function buildRows(parts: AnyToolPart[], thoughts: AggregateThought[]): TextAggregateRow[] {
  const rows: TextAggregateRow[] = []
  parts.forEach((part, index) => {
    const previous = rows.at(-1)
    const same = previous !== undefined
      && part.type === "dynamic-tool" && previous.part.type === "dynamic-tool"
      && part.toolName === "read" && previous.part.toolName === "read"
      && toolRanInSandbox(part) === toolRanInSandbox(previous.part)
      && JSON.stringify(part.input) === JSON.stringify(previous.part.input)
      && settledStatus(part) === "done" && settledStatus(previous.part) === "done"
      && !thoughts.some((thought) => thought.afterIndex === index)
    if (same) {
      previous.part = part
      previous.repeat += 1
      return
    }
    rows.push({ part, index, repeat: 1 })
  })
  return rows
}

function commandOf(part: AnyToolPart): string {
  return isBashToolPart(part) ? part.input?.command?.trim() ?? "" : ""
}

function outputOf(part: AnyToolPart): string | null {
  if (part.state === "output-error") return part.errorText?.trim() || null
  if (part.state !== "output-available") return null
  const output = part.output
  if (typeof output === "string") return output.trim() || null
  if (output && typeof output === "object" && "output" in output && typeof output.output === "string") return output.output.trim() || null
  return null
}

function editTexts(part: AnyToolPart): { removed: string | null; added: string | null } | null {
  if (isEditToolPart(part)) return { removed: part.input?.oldString ?? null, added: part.input?.newString ?? null }
  if (isWriteToolPart(part)) return { removed: null, added: part.input?.content ?? null }
  return null
}

function TextStepRow({ row, status, disclosureKey, onOpenImage }: {
  onOpenImage?: (key: string) => void
  row: TextAggregateRow
  status: TextStepStatus
  disclosureKey: string | undefined
}) {
  const part = row.part
  const [open, setOpen] = useWorkbenchDisclosure(disclosureKey)
  const sentence = textStepSentence(part, status)
  const stepNote = useSandboxToolStep(part, status === "running")
  const command = commandOf(part)
  const output = outputOf(part)
  const edit = status === "failed" ? null : editTexts(part)
  const stats = textDiffStats(part)
  const failure = status === "failed" && !command ? output : null
  const expandable = Boolean(command || (edit && (edit.added || edit.removed)) || failure)
  const tone = status === "failed" ? "failed" : status === "waiting" ? "waiting" : status === "running" ? "running" : "normal"
  const images = onOpenImage ? readImagesOf(part) : []
  const family = getToolFamily(part)
  const sentenceLine = (verb: string) => (
    <TextSentenceLine verb={stepNote ?? verb} object={stepNote ? undefined : sentence.object} title={stepNote ? undefined : sentence.title} tone={tone} />
  )
  const line = (
    <>
      {family === "read" && status === "done" ? (
        <PublicPart path="tools.read.summary" value={{ label: sentence.verb }}>
          {({ label }) => sentenceLine(label)}
        </PublicPart>
      ) : family === "read" && status === "failed" ? (
        <PublicPart path="tools.read.error" value={{}}>{sentenceLine(sentence.verb)}</PublicPart>
      ) : sentenceLine(sentence.verb)}
      <SandboxToolTag part={part} />
      {row.repeat > 1 ? (
        <PublicPart path="tools.step.repeat" value={{ count: row.repeat }}>
          <RailMeta><span data-tool-aggregate-repeat>×{row.repeat}</span></RailMeta>
        </PublicPart>
      ) : null}
      {stats ? <TextDiffStats added={stats.added} removed={stats.removed} /> : null}
      {expandable ? (
        <PublicPart path="tools.step.indicator" value={{ expanded: open }}>
          <TrailingChevron open={open} />
        </PublicPart>
      ) : null}
    </>
  )
  return (
    <div data-tool-aggregate-row="" data-text-step-row={status} className="flex min-w-0 flex-col gap-1.5">
      <PublicPart path="tools.step.summary" value={{ family, status, expandable, expanded: open }}>
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? t("text_activity.hide_details", { label: `${sentence.verb} ${sentence.object}` }) : t("text_activity.show_details", { label: `${sentence.verb} ${sentence.object}` })}
            onClick={() => {
              setOpen(!open)
            }}
            className={cn(RAIL_ROW, RAIL_LINE, "w-full cursor-pointer text-start hover:text-foreground")}
          >
            {line}
          </button>
        ) : (
          <div className={cn(RAIL_ROW, RAIL_LINE)}>
            {line}
            {images.map((image) => <ImageThumbnail key={image.key} image={image} onOpen={() => onOpenImage?.(image.key)} />)}
          </div>
        )}
      </PublicPart>
      {open && command ? (
        <PublicPart path="tools.step.command" value={{ status }}>
          <TextCommandCard command={command} output={output} failed={status === "failed"} />
        </PublicPart>
      ) : null}
      {open && edit ? (
        <PublicPart path="tools.step.diff" value={{ status }}>
          <TextDiffCard removed={edit.removed} added={edit.added} />
        </PublicPart>
      ) : null}
      {open && failure ? (
        <PublicPart path="tools.step.error" value={{ family }}>
          <TextTechnicalDetails><pre className="whitespace-pre-wrap break-words font-mono">{failure}</pre></TextTechnicalDetails>
        </PublicPart>
      ) : null}
    </div>
  )
}

type GroupProps = {
  parts: AnyToolPart[]
  groupLabel?: string
  messageId?: string
  thoughts?: AggregateThought[]
  className?: string
}

function completeV2Read(output: string) {
  const [header, ...rows] = output.split("\n")
  if (!rows.length) return /^Read (?:file .+, 0 lines|directory .+, 0 entries)$/.test(header)

  const range = /^Read (file .+, lines|directory .+, entries) ([1-9]\d*)-([1-9]\d*)$/.exec(header)
  if (!range) return false
  const first = Number(range[2])
  const last = Number(range[3])
  if (!Number.isSafeInteger(last) || last - first + 1 !== rows.length) return false
  if (range[1].startsWith("directory ")) return rows.every(row => row.length > 0 && !row.startsWith("[Output truncated."))
  return rows.every((row, index) => row.startsWith(String(first + index) + ": ") && !/\(line truncated to \d+ chars\)$/.test(row))
}

function successfulRead(part: AnyToolPart) {
  if (getToolFamily(part) !== "read" || part.state !== "output-available" || part.preliminary ||
      part.approval || readImagesOf(part).length || typeof part.output !== "string") return false
  if (part.output.startsWith("Read ")) return completeV2Read(part.output)
  const body = part.output.trim().replace(/^<path>[^<>]*<\/path>\s*/, "")
  return /^(?:<type>file<\/type>\s*)?<content>[\s\S]*<\/content>$/.test(body)
    || /^(?:<type>directory<\/type>\s*)?<entries>[\s\S]*<\/entries>$/.test(body)
}

export function TextToolAggregateGroup(props: GroupProps) {
  return (
    <PublicPart path="tools.group" value={{ results: defaultToolResults }}>
      {({ results }) => <ActivityRows {...props} hideReads={results === "hideSuccessfulReads"} />}
    </PublicPart>
  )
}

function ActivityRows({ parts: original, messageId, thoughts = [], className, groupLabel, hideReads }: GroupProps & { hideReads: boolean }) {
  const offsets: number[] = []
  let kept = 0
  const parts = hideReads ? original.filter(part => {
    offsets.push(kept)
    if (successfulRead(part)) return false
    kept++
    return true
  }) : original
  const groupKey = original[0]?.toolCallId ?? "aggregate"
  const latestToolCallId = parts.at(-1)?.toolCallId ?? groupKey
  const keyFor = (id: string, detail: string) => messageId ? JSON.stringify(["tool", messageId, id, detail]) : undefined
  const [expanded, setExpanded] = useWorkbenchDisclosure(keyFor(groupKey, "expanded"))
  const [showAll, setShowAll] = useWorkbenchDisclosure(keyFor(groupKey, "show-all"))
  const resolveLifecycle = useCurrentToolLifecycleResolver()

  const inFlightPart = parts.find((part) => isToolPartInFlight(part))
  const currentLifecycle = resolveLifecycle(inFlightPart?.toolCallId ?? "", Boolean(inFlightPart))
  const groupSandboxStep = useSandboxToolStep(inFlightPart, currentLifecycle === "running")
  const lifecycle = getToolAggregateLifecycle(parts, currentLifecycle)
  const running = lifecycle === "running"
  const rowStatus = (part: AnyToolPart): TextStepStatus => {
    if (!isToolPartInFlight(part)) return settledStatus(part)
    const own = resolveLifecycle(part.toolCallId, true)
    return own === "running" || own === "waiting" ? own : "unknown"
  }

  const images = parts.flatMap(readImagesOf)
  const [viewing, setViewing] = useState<string | null>(null)
  const viewed = images.findIndex((image) => image.key === viewing)
  const viewer = images.length > 0 ? (
    <MediaViewer items={images.map((image) => ({ ...image, kind: "image" }))} index={viewed < 0 ? null : viewed}
      onIndexChange={(index) => setViewing(index === null ? null : images[index]?.key ?? null)} />
  ) : null

  const position = (thought: AggregateThought) => hideReads ? offsets[thought.afterIndex] ?? parts.length : thought.afterIndex
  const rows = buildRows(parts, hideReads ? thoughts.map(item => ({ ...item, afterIndex: position(item) })) : thoughts)
  const thoughtsAt = (index: number) => thoughts.filter(thought => position(thought) === index)
  const thoughtRow = (thought: AggregateThought, slot: string) => (
    <div key={`thought-${slot}-${thought.afterIndex}`} data-tool-aggregate-thought="">
      <ReasoningBlock disclosureKey={keyFor(groupKey, `thought-${thought.afterIndex}`)} text={thought.text} isStreaming={thought.isStreaming} durationMs={thought.durationMs} />
    </div>
  )

  if (hideReads && !parts.length) {
    return thoughts.length ? <div className={className}>{thoughts.map(item => thoughtRow(item, "remaining"))}</div> : null
  }

  const solo = rows.length === 1 && thoughts.length === 0 ? rows[0] : undefined
  if (solo) {
    return (
      <div className={className} data-tool-aggregate={latestToolCallId} data-tool-lifecycle={lifecycle}>
        <TextStepRow row={solo} status={rowStatus(solo.part)} disclosureKey={keyFor(solo.part.toolCallId, "details")} onOpenImage={setViewing} />
        {viewer}
      </div>
    )
  }

  const segments = textGroupSummary(parts, running ? "present" : "past")
  const stats = textGroupDiffStats(parts)
  const failedCount = parts.filter(part => settledStatus(part) === "failed").length
  const visibleRows = showAll ? rows : rows.slice(0, ROW_CAP)
  const hiddenCount = rows.length - visibleRows.length
  const trailingThoughts = hiddenCount > 0 ? [] : thoughts.filter(thought => position(thought) >= parts.length)

  return (
    <div className={className} data-tool-aggregate={latestToolCallId} data-tool-lifecycle={lifecycle}>
      <div className="flex min-w-0 items-center gap-2">
        <PublicPart path="tools.group.summary" value={{ status: lifecycle, count: parts.length, expanded }}>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => {
              setExpanded(!expanded)
            }}
            className={cn(RAIL_ROW, RAIL_LINE, "w-full cursor-pointer text-start hover:text-foreground")}
          >
            {lifecycle === "waiting" ? <TextSentenceLine verb={t("text_activity.waiting_for_you")} tone="waiting" className="shrink-0" /> : null}
            <span data-text-group-summary="" className="min-w-0 shrink truncate">
              {groupSandboxStep ?? (parts.length === original.length ? groupLabel : null) ?? segments.map((segment, index) => (
                <Fragment key={segment.verb}>
                  {index > 0 ? <span className="text-slate-9">, </span> : null}
                  <span className="text-muted-foreground">{segment.verb}</span>
                  <span className="text-slate-9" title={segment.title}>{` ${segment.object}`}</span>
                </Fragment>
              ))}
            </span>
            <SandboxGroupTag parts={parts} />
            {stats ? <TextDiffStats added={stats.added} removed={stats.removed} /> : null}
            {failedCount > 0 ? (
              <PublicPart path="tools.group.failures" value={{ count: failedCount }}>
                <RailMeta>{t("text_activity.failed_count", { count: failedCount })}</RailMeta>
              </PublicPart>
            ) : null}
            <PublicPart path="tools.group.indicator" value={{ expanded }}>
              <TrailingChevron open={expanded} />
            </PublicPart>
          </button>
        </PublicPart>
        <ImageStrip images={images} onOpen={(index) => setViewing(images[index]?.key ?? null)} />
      </div>
      {viewer}

      {expanded ? (
        <div className="mt-2 flex flex-col gap-2">
          {visibleRows.map((row) => (
            <Fragment key={row.part.toolCallId}>
              {thoughtsAt(row.index).map((thought) => thoughtRow(thought, String(row.index)))}
              <TextStepRow row={row} status={rowStatus(row.part)} disclosureKey={keyFor(row.part.toolCallId, "details")} onOpenImage={setViewing} />
            </Fragment>
          ))}
          {trailingThoughts.map((thought) => thoughtRow(thought, "trailing"))}
          {hiddenCount > 0 ? (
            <PublicPart path="tools.group.showMore" value={{ label: t("text_activity.show_more_steps", { count: hiddenCount }), count: hiddenCount }}>
              {({ label }) => (
                <button type="button" onClick={() => setShowAll(true)} className="w-fit text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                  {label}
                </button>
              )}
            </PublicPart>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
