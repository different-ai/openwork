import { ArrowUp, ChevronDown, FileText, Globe, KeyRound, Square, SquareTerminal } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Message, MessageContent } from "@/components/ui/message";
import { cn } from "@/lib/utils";

import { Stage } from "./case-layout";
import type { AgentTurnProps, ChatFrameProps, StepProps, UserTurnProps } from "./contracts";

export function ChatFrame({ children, dock, pills, working = false, height = 520, className }: ChatFrameProps) {
  return (
    <div
      data-testid="prototype-chat-frame"
      className={cn("mx-auto flex w-full max-w-[760px] min-w-0 flex-col rounded-[var(--dls-radius-lg)] border border-border bg-dls-surface", className)}
      style={{ height }}
    >
      <div
        role="region"
        aria-label="Chat transcript"
        tabIndex={0}
        className="flex min-h-0 flex-1 flex-col-reverse overflow-x-hidden overflow-y-auto overscroll-y-contain rounded-t-[var(--dls-radius-lg)] px-3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
      >
        <div className="mx-auto mb-auto w-full max-w-[720px] shrink-0 px-1 py-4 sm:px-3">
          {children}
        </div>
      </div>
      <div className="shrink-0 px-3 pb-3">
        <div className="relative rounded-[var(--dls-radius)] border border-dls-border bg-dls-surface">
          {dock ? (
            <div className="relative z-10 border-b border-dls-border has-[.border-b]:border-b-0">
              {dock}
            </div>
          ) : null}
          <div className="px-4 pt-3 pb-2">
            <div className="min-h-6 text-base leading-6 text-dls-secondary/70 lg:text-sm">
              {working ? "Working…" : "Describe your task"}
            </div>
            <div className="mt-2 flex items-center gap-1.5">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                <span className="inline-flex h-9 items-center gap-1.5 rounded-full px-2.5 text-sm text-muted-foreground">
                  Auto <ChevronDown aria-hidden="true" className="size-3" strokeWidth={1.5} />
                </span>
                {pills}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled
                aria-label={working ? "Stop" : "Send"}
                className={cn(
                  "rounded-full disabled:opacity-100",
                  working ? "bg-dls-accent text-[var(--dls-accent-fg)]" : "bg-gray-4 text-gray-10",
                )}
              >
                {working ? (
                  <Square aria-hidden="true" className="size-3" fill="currentColor" />
                ) : <ArrowUp aria-hidden="true" className="size-4" strokeWidth={1.5} />}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function UserTurn({ children }: UserTurnProps) {
  return (
    <Message data-message-role="user" className="mt-5 mb-4 flex-col items-end first:mt-0">
      <MessageContent className="max-w-[85%] rounded-3xl bg-muted px-4 py-2.5 leading-6 not-prose sm:max-w-[75%] !select-text">
        <div className="whitespace-pre-wrap">{children}</div>
      </MessageContent>
    </Message>
  );
}

export function AgentTurn({ children }: AgentTurnProps) {
  return (
    <Message data-message-role="assistant" className="mt-2 mb-2 flex-col items-start first:mt-0 last:mb-0">
      <MessageContent className="w-full min-w-0 flex-1 bg-transparent p-0">
        {children}
      </MessageContent>
    </Message>
  );
}

const STEP_ICONS = { terminal: SquareTerminal, globe: Globe, key: KeyRound, file: FileText };

export function Step({ icon = "dot", label, meta, running = false }: StepProps) {
  const Icon = icon === "dot" ? null : STEP_ICONS[icon];
  return (
    <div className="flex min-h-6.5 min-w-0 items-center gap-2 text-sm text-muted-foreground" data-running={running || undefined}>
      <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center">
        {Icon ? <Icon className="size-3.5" strokeWidth={1.5} /> : <span className="size-1 rounded-full bg-current" />}
      </span>
      <span className="min-w-0 flex-1 truncate">
        <span className={running ? "ow-text-shimmer" : undefined}>{label}</span>
      </span>
      {meta != null ? <span className="shrink-0 whitespace-nowrap text-right text-[11px] tabular-nums text-muted-foreground/80">{meta}</span> : null}
    </div>
  );
}

function ExampleTranscript() {
  return (
    <>
      <UserTurn>Summarize my Freestyle VMs and stop the idle ones</UserTurn>
      <AgentTurn>I’ll check which VMs are running and which have been idle for at least a week.</AgentTurn>
      <Step icon="dot" label="Checked the idle cutoff" meta="1s" />
      <Step icon="globe" label="Read the Freestyle documentation" meta="2s" />
      <Step icon="file" label="Wrote the VM summary script" meta="3s" />
      <Step icon="terminal" label="Preparing to run the script" running />
    </>
  );
}

export function Preview() {
  const stageClass = "mx-auto w-full max-w-[760px]";
  return (
    <div className="flex flex-col gap-6">
      <Stage label="Transcript" className={stageClass}>
        <ChatFrame><ExampleTranscript /></ChatFrame>
      </Stage>
      <Stage label="Consent dock" className={stageClass}>
        <ChatFrame
          working
          dock={<div className="flex h-24 items-center px-4 text-sm text-dls-secondary">The consent card docks here</div>}
        >
          <ExampleTranscript />
        </ChatFrame>
      </Stage>
      <Stage label="Composer pills and scrolling" className={stageClass}>
        <ChatFrame
          height={360}
          pills={<span className="inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-sm text-muted-foreground"><KeyRound aria-hidden="true" className="size-4" strokeWidth={1.5} />2 keys</span>}
        >
          <UserTurn>How do we decide which VMs are idle?</UserTurn>
          <AgentTurn>For this task, a VM is idle if it hasn’t been active for at least seven days.</AgentTurn>
          <Step icon="file" label="Read the workspace’s idle cutoff" meta="1s" />
          <ExampleTranscript />
        </ChatFrame>
      </Stage>
    </div>
  );
}
