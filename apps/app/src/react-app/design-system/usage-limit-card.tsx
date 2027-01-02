import type { ReactNode } from "react";
import { Clock, FileCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PublicPart } from "@/react-app/kernel/modules/public-part";

export function UsageLimitCard({ testId, kind, title, reset, saved = true, actions, children, onRetry }: {
  testId: string;
  kind: string;
  title: ReactNode;
  reset: ReactNode | null;
  saved?: boolean;
  actions: ReactNode;
  children?: ReactNode;
  onRetry?: () => void;
}) {
  return (
    <section role="status" data-testid={testId} data-kind={kind} className="not-prose mx-auto mb-2 flex w-full max-w-3xl flex-col gap-2.5 rounded-[14px] border border-border bg-background px-4 py-3">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="text-[13px] font-medium leading-5 text-foreground">{title}</h2>
        {(reset || saved) && <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-4 text-muted-foreground">
          {reset ? <span className="inline-flex items-center gap-1"><Clock aria-hidden="true" className="size-3.5" />{reset}</span> : null}
          {saved ? (
            <PublicPart path="composer.usage.saved" value={{ Icon: FileCheck }}>
              {({ Icon }) => <span className="inline-flex items-center gap-1"><Icon aria-hidden="true" className="size-3.5" />Your message is saved</span>}
            </PublicPart>
          ) : null}
        </p>}
      </div>
      {children}
      <div className="flex flex-wrap items-center gap-1.5">{actions}{onRetry ? <UsageLimitRetry onRetry={onRetry} /> : null}</div>
    </section>
  );
}

export function UsageLimitRetry({ onRetry }: { onRetry: () => void }) {
  return (
    <PublicPart path="composer.usage.retry" value={{ label: "Retry", title: "Retry task" }}>
      {({ label, title }) => <Button size="sm" variant="ghost" aria-label={title} title={title} data-testid="session-error-resume" onClick={onRetry}>{label}</Button>}
    </PublicPart>
  );
}
