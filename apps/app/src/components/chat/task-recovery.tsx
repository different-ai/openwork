import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { CodeXml, LoaderCircle } from "lucide-react";
import { PublicPart } from "@openwork/ui/modules";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

export const ProviderTestContext = createContext<(() => void) | null>(null);

type ModelRecovery = {
  messageId?: string;
  label: string;
  proceed: () => void;
  attach: (button: HTMLButtonElement | null) => void;
};
export const ModelRecoveryContext = createContext<ModelRecovery | null>(null);

export function useModelRecovery(messageId?: string) {
  const recovery = useContext(ModelRecoveryContext);
  return recovery && recovery.messageId === messageId ? recovery : null;
}

export function ContinueWithModel({ label, proceed, attach }: ModelRecovery) {
  return <PublicPart path="chat.recovery.continue" value={{ label: `Continue with ${label}` }}>
    {({ label }) => <Button ref={attach} type="button" size="sm" data-testid="session-error-continue" onClick={proceed}>{label}</Button>}
  </PublicPart>;
}

export function useProviderTest(kind: string) {
  const open = useContext(ProviderTestContext);
  return ["provider-credentials", "provider-payment-required", "provider-access-denied", "model-unavailable"].includes(kind) ? open : null;
}

export function ProviderRecoveryActions({ test, change }: { test: () => void; change?: () => void }) {
  return <PublicPart path="chat.recovery.provider" value={{ canChange: Boolean(change) }}>
    <PublicPart path="chat.recovery.provider.test" value={{ label: "Test connection" }}>
      {({ label }) => <Button type="button" variant="ghost" size="xs" onClick={test}>{label}</Button>}
    </PublicPart>
    {change ? <PublicPart path="chat.recovery.provider.change" value={{ label: "Change model" }}>
      {({ label }) => <Button type="button" variant="ghost" size="xs" onClick={change}>{label}</Button>}
    </PublicPart> : null}
  </PublicPart>;
}

export function TaskRecovery(props: {
  title: string;
  state?: "failed" | "paused" | "retrying";
  description?: ReactNode;
  beforeRetry?: ReactNode;
  actions?: ReactNode;
  technicalDetails?: string | null;
  testId?: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
  retryTestId?: string;
  retryLabel?: string;
  compact?: boolean;
  emphasized?: boolean;
}) {
  const state = props.state ?? "failed";
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const details = props.technicalDetails?.trim();
  const hasDetails = details && details.replace(/^Message:\s*/, "") !== props.title.trim();
  const retryIntent = props.retryLabel ?? "Retry task";

  return (
    <PublicPart path="chat.recovery" value={{ state, condensed: Boolean(props.compact) }}>
      <Collapsible open={open} onOpenChange={setOpen}
        className={props.compact ? "group/recovery not-prose min-w-0 py-1" : "group/recovery not-prose mx-auto w-full max-w-3xl px-2 py-2 md:px-10"}
        data-testid={props.testId}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {state === "retrying" ? (
            <PublicPart path="chat.recovery.indicator" value={{ Icon: LoaderCircle }}>
              {({ Icon }) => <Icon aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />}
            </PublicPart>
          ) : null}
          <p role={state === "failed" ? "alert" : "status"}
            className={cn("min-w-0 text-sm leading-6", state === "failed" || props.emphasized ? "font-medium text-foreground" : "text-dls-secondary")}>
            {props.title}
          </p>
          {props.description ? <span className="min-w-0 text-xs leading-6 text-muted-foreground">{props.description}</span> : null}
          <div className="flex min-w-0 flex-wrap items-center gap-1 text-foreground">
            {props.beforeRetry}
            {props.onRetry ? (
              <PublicPart path="chat.recovery.retry" value={{ label: props.retryLabel === "Check status" ? "Check status" : "Retry", state, disabled: Boolean(props.retryDisabled) }}>
                {({ label }) => (
                  <Button type="button" variant="ghost" size="xs" title={retryIntent}
                    aria-label={label === "Retry" || label === retryIntent ? retryIntent : `${label} (${retryIntent})`}
                    data-testid={props.retryTestId} disabled={props.retryDisabled} onClick={props.onRetry}>
                    {label}
                  </Button>
                )}
              </PublicPart>
            ) : null}
            {props.actions}
            {hasDetails ? (
              <PublicPart path="chat.recovery.details" value={{ label: "Technical details", Icon: CodeXml, expanded: open }}>
                {({ label, Icon }) => (
                  <CollapsibleTrigger data-testid="session-error-details-toggle"
                    className={cn(
                      "text-muted-foreground transition-opacity duration-150 motion-reduce:transition-none",
                      open ? "opacity-100" : "opacity-0 group-hover/recovery:opacity-100 group-focus-within/recovery:opacity-100 pointer-coarse:opacity-100",
                    )}
                    render={<Button type="button" variant={open ? "secondary" : "ghost"} size="icon-xs" aria-label={label} title={label} />}>
                    <Icon aria-hidden="true" />
                  </CollapsibleTrigger>
                )}
              </PublicPart>
            ) : null}
          </div>
        </div>
        {hasDetails ? <CollapsibleContent data-testid="session-error-details"
          className="overflow-hidden transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none">
          <div className="mt-2 flex min-w-0 items-start justify-between gap-3 rounded-md bg-muted px-3 py-2 text-muted-foreground">
            <pre className="max-h-60 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-5">{details}</pre>
            <PublicPart path="chat.recovery.details.copy" value={{ label: "Copy", copied }}>
              {({ label }) => (
                <Button type="button" size="xs" variant="ghost" className="shrink-0" onClick={() => {
                  void navigator.clipboard.writeText(details).then(() => setCopied(true)).catch(() => {});
                }}>{copied ? "Copied" : label}</Button>
              )}
            </PublicPart>
          </div>
        </CollapsibleContent> : null}
      </Collapsible>
    </PublicPart>
  );
}
