import { Lock } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

import { CHAT, FIRST_USE, MEMBERS, POLICIES, resolve, type LayerRef, type TraceStep } from "../model";
import { Stage } from "./case-layout";
import type { WhyStackProps } from "./contracts";

const DECISION_LABEL: Partial<Record<TraceStep["effect"], string>> = {
  asks: "Decided: ask",
  allows: "Decided: allowed",
  blocks: "Decided: blocked",
};

function changeHint({ layer, name }: LayerRef) {
  switch (layer) {
    case "org":
      return `An admin at ${name.replace(/^Everyone at /, "")} can change this rule.`;
    case "team":
      return `An admin of ${name} can change this rule.`;
    case "member":
      return "You can change this in Settings, under Permissions.";
    case "chat":
      return "Applies to this chat only.";
  }
}

function LayerStack({ trace }: Pick<WhyStackProps, "trace">) {
  const decidingLayer = trace.find((step) => step.decisive)?.layer;

  return (
    <div className="min-w-0" data-testid="prototype-why-stack">
      <ol role="list" className="list-none">
        {trace.map(({ layer, effect, text, decisive }) => {
          const locked = effect === "bounds" || effect === "blocks";
          return (
            <li
              key={`${layer.layer}:${layer.name}`}
              className="group/layer relative pb-3 pl-6 last:pb-0"
            >
              <span aria-hidden="true" className="absolute inset-y-0 left-2 w-px -translate-x-1/2">
                <span className="absolute inset-x-0 top-0 h-2 bg-border group-first/layer:hidden" />
                <span className="absolute inset-x-0 top-3.5 bottom-0 bg-border group-last/layer:hidden" />
                <span
                  className={cn(
                    "absolute left-1/2 -translate-x-1/2 rounded-full",
                    decisive
                      ? "top-1.5 size-2 bg-foreground"
                      : "top-1.75 size-1.5 border border-muted-foreground/70 bg-background",
                  )}
                />
              </span>
              <div className="flex items-center justify-between gap-2">
                <div className={cn("flex min-w-0 items-center gap-1.5 text-[13px] leading-5", decisive ? "font-semibold text-foreground" : "font-medium text-muted-foreground")}>
                  <span className="wrap-anywhere">{layer.name}</span>
                  {locked ? (
                    <Lock aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                  ) : null}
                </div>
                {decisive ? (
                  <span className="shrink-0 text-[11px] leading-5 font-medium text-foreground/80">
                    {DECISION_LABEL[effect]}
                  </span>
                ) : effect === "bounds" ? (
                  <span className="shrink-0 text-[11px] leading-5 text-muted-foreground">Sets limit</span>
                ) : null}
              </div>
              <p className={cn("mt-0.5 text-xs leading-4.5 wrap-anywhere", decisive ? "text-foreground/90" : "text-muted-foreground")}>{text}</p>
            </li>
          );
        })}
      </ol>
      {decidingLayer ? (
        <p className="mt-3 border-t border-border pt-2.5 pl-6 text-xs leading-4.5 text-muted-foreground">
          {changeHint(decidingLayer)}
        </p>
      ) : null}
    </div>
  );
}

export function WhyStack({ trace, variant = "inline", triggerLabel = "Why am I asked?" }: WhyStackProps) {
  if (variant === "inline") return <LayerStack trace={trace} />;

  return (
    <Popover>
      <PopoverTrigger render={<Button type="button" variant="ghost" size="xs" className="text-xs font-normal text-muted-foreground hover:text-foreground" />}>
        {triggerLabel}
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={triggerLabel} className="w-80">
        <LayerStack trace={trace} />
      </PopoverContent>
    </Popover>
  );
}

export function Preview() {
  const firstUse = { chat: CHAT, use: FIRST_USE };
  const examples = [
    { label: "First use in this chat", trace: resolve({ ...firstUse, policy: POLICIES.open, member: MEMBERS.maya }).trace },
    { label: "Engineering allows it", trace: resolve({ ...firstUse, policy: POLICIES.trusting, member: MEMBERS.maya }).trace },
    { label: "Finance is stricter", trace: resolve({ ...firstUse, policy: POLICIES.trusting, member: MEMBERS.priya }).trace },
    { label: "Blocked by Everyone", trace: resolve({ ...firstUse, policy: POLICIES.locked, member: MEMBERS.maya }).trace },
  ];

  return (
    <div className="flex flex-col gap-8">
      <div className="grid max-w-3xl gap-8 sm:grid-cols-2">
        {examples.map(({ label, trace }) => (
          <Stage key={label} label={label} className="max-w-[22.5rem] gap-3">
            <WhyStack trace={trace} />
          </Stage>
        ))}
      </div>
      <Stage label="Popover">
        <div className="flex flex-wrap items-center gap-2">
          <WhyStack variant="popover" trace={examples[0].trace} />
          <WhyStack variant="popover" trace={examples[1].trace} triggerLabel="Why wasn't I asked?" />
        </div>
      </Stage>
    </div>
  );
}
