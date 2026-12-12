import { useId, useState } from "react";
import { KeyRound, Lock } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

import { SECRETS } from "../model";
import { Stage } from "./case-layout";
import type { ChatSecretsPillProps } from "./contracts";

export function ChatSecretsPill({ items, onStop, handsOff, onHandsOffChange, handsOffLocked, defaultOpen }: ChatSecretsPillProps) {
  const labelId = useId();
  const stateId = useId();
  const notAsking = Boolean(handsOff && !handsOffLocked);
  const count = `${items.length} ${items.length === 1 ? "key" : "keys"}`;
  const pillLabel = notAsking
    ? (items.length ? `${count}, not asking` : "Not asking")
    : items.length ? count : "No keys";

  return (
    <Popover defaultOpen={defaultOpen}>
      <PopoverTrigger
        type="button"
        data-testid="prototype-chat-secrets-pill"
        className={cn(
          "inline-flex h-9 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
          notAsking
            ? "border border-border bg-muted font-medium text-foreground hover:bg-muted/80"
            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
        )}
      >
        <KeyRound aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={1.5} />
        <span className="truncate">{pillLabel}</span>
        {notAsking ? <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-foreground" /> : null}
      </PopoverTrigger>
      <PopoverContent aria-label="Keys in this chat" side="top" align="start" sideOffset={8} initialFocus={false} className="w-87 gap-0 rounded-2xl px-3 py-0">
        {items.length ? (
          <div>
            <div className="flex items-center justify-between border-b border-border py-2 text-[11px] font-medium text-muted-foreground">
              <span>Allowed in this chat</span>
              <span className="tabular-nums">{count}</span>
            </div>
            <ul className="divide-y divide-border">
              {items.map(({ secret, where, by, uses }) => {
                const fromPolicy = by.layer === "team" || by.layer === "org";
                const owner = fromPolicy ? by.name : "you";
                const coverage = where.trim();
                const sentence = coverage && !/[.!?]$/.test(coverage) ? `${coverage}.` : coverage;

                return (
                  <li key={secret.id} className="py-2.5">
                    <div className="flex min-h-6 items-center justify-between gap-2">
                      <span className="min-w-0 truncate font-mono text-xs text-foreground" title={secret.name}>{secret.name}</span>
                      {fromPolicy ? (
                        <span className="flex min-w-0 max-w-1/2 items-center gap-1 text-xs text-muted-foreground" title={`Set by ${by.name}`}>
                          <Lock aria-hidden="true" className="size-3 shrink-0" strokeWidth={1.5} />
                          <span className="truncate">Set by {by.name}</span>
                        </span>
                      ) : (
                        <Button type="button" variant="ghost" size="xs" className="shrink-0 text-muted-foreground hover:text-foreground" aria-label={`Stop allowing ${secret.name}`} disabled={!onStop} onClick={() => onStop?.(secret.id)}>
                          Stop
                        </Button>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs leading-4.5 wrap-anywhere text-muted-foreground">
                      {sentence ? `${sentence} ` : ""}Allowed by {owner}.{" "}
                      <span className="whitespace-nowrap">Used {uses} {uses === 1 ? "time" : "times"}.</span>
                    </p>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : (
          <p className="py-3 text-xs leading-4.5 text-pretty text-muted-foreground">No secrets allowed in this chat yet. You’ll be asked the first time one is needed.</p>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-t border-border py-3">
          <span id={labelId} className="text-[13px] font-medium text-foreground">Don't ask in this chat</span>
          <Switch
            size="sm"
            aria-labelledby={labelId}
            aria-describedby={stateId}
            checked={notAsking}
            disabled={Boolean(handsOffLocked)}
            readOnly={!onHandsOffChange}
            onCheckedChange={onHandsOffChange}
          />
          <p id={stateId} className="col-span-full flex items-start gap-1.5 text-xs leading-4.5 text-muted-foreground">
            {handsOffLocked ? (
              <>
                <Lock aria-hidden="true" className="mt-0.5 size-3 shrink-0" strokeWidth={1.5} />
                <span>{handsOffLocked.reason}</span>
              </>
            ) : notAsking ? "New secrets are used without asking until this chat ends. A new site still asks."
              : "You are asked the first time each secret is used."}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}

const MEMBER_KEYS: ChatSecretsPillProps["items"] = [
  { secret: SECRETS.freestyle, scope: "chat", by: { layer: "member", name: "You" }, where: "Any command in this chat", uses: 3 },
  { secret: SECRETS.daytona, scope: "chat", by: { layer: "member", name: "You" }, where: "Any command in this chat", uses: 1 },
];

const MIXED_KEYS: ChatSecretsPillProps["items"] = [
  { secret: SECRETS.github, scope: "chat", by: { layer: "member", name: "You" }, where: "Any command in this chat", uses: 1 },
  { secret: SECRETS.freestyle, scope: "chat", by: { layer: "team", name: "Engineering" }, where: "Any command in this chat", uses: 3 },
];

function PreviewStage({ label, items: initialItems, handsOff: initialHandsOff = false, handsOffLocked }: Pick<ChatSecretsPillProps, "items" | "handsOff" | "handsOffLocked"> & { label: string }) {
  const [items, setItems] = useState(initialItems);
  const [handsOff, setHandsOff] = useState(initialHandsOff);

  return (
    <Stage label={label} className="h-90 justify-between">
      <div className="self-start">
        <ChatSecretsPill
          defaultOpen
          items={items}
          handsOff={handsOff}
          handsOffLocked={handsOffLocked}
          onStop={(id) => setItems((current) => current.filter(({ secret }) => secret.id !== id))}
          onHandsOffChange={setHandsOff}
        />
      </div>
    </Stage>
  );
}

export function Preview() {
  return (
    <div className="grid max-w-4xl gap-6 min-[1180px]:grid-cols-2">
      <PreviewStage label="Allowed by you" items={MEMBER_KEYS} />
      <PreviewStage label="Allowed by you and Engineering" items={MIXED_KEYS} />
      <PreviewStage label="Empty" items={[]} />
      <PreviewStage label="Not asking" items={MEMBER_KEYS} handsOff />
      <PreviewStage label="Locked by Finance" items={[]} handsOffLocked={{ by: { layer: "team", name: "Finance" }, reason: "Finance asks you every time." }} />
    </div>
  );
}
