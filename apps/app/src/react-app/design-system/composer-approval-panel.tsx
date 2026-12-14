import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { t } from "@/i18n";

export function ComposerApprovalPanel({ children, ...props }: { children: ReactNode } & React.ComponentProps<"div">) {
  return <div className="@container/approval overflow-hidden border-b border-foreground/15 bg-muted/30" {...props}>{children}</div>;
}

export function ComposerApprovalHeader({ icon, title, children, actions, stacked }: {
  icon: ReactNode;
  title: ReactNode;
  children: ReactNode;
  actions: ReactNode;
  stacked?: boolean;
}) {
  return <div className={`flex flex-col gap-3 px-4 py-3 ${stacked ? "" : "@2xl/approval:flex-row @2xl/approval:items-center @2xl/approval:justify-between"}`}>
    <div className="flex min-w-0 items-start gap-3">
      <div aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground [&_svg]:size-4">
        {icon}
      </div>
      <div className="min-w-0">
        <div className="text-sm font-medium leading-5 text-dls-text">{title}</div>
        <div className="mt-0.5 text-xs leading-5 text-dls-secondary">{children}</div>
      </div>
    </div>
    <div className={`flex shrink-0 flex-wrap items-center gap-2 ${stacked ? "" : "justify-end"}`}>{actions}</div>
  </div>;
}

export function ComposerApprovalActions({ disabled, onDeny, onAllowOnce, children }: {
  disabled?: boolean;
  onDeny: () => void;
  onAllowOnce: () => void;
  children?: ReactNode;
}) {
  return <>
    <Button type="button" variant="outline" size="sm" onClick={onDeny} disabled={disabled}>
      {t("session.deny")}
    </Button>
    <Button type="button" size="sm" onClick={onAllowOnce} disabled={disabled}>
      {t("session.allow_once")}
    </Button>
    {children}
  </>;
}

export function ApprovalLoadError({ onRetry }: { onRetry: () => void }) {
  return <div className="flex items-center gap-2">
    <p role="status" className="text-xs text-dls-secondary">{t("tool_approvals.load_failed")}</p>
    <Button type="button" size="sm" variant="ghost" onClick={onRetry}>{t("tool_approvals.retry")}</Button>
  </div>;
}
