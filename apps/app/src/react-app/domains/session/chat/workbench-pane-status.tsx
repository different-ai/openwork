/** @jsxImportSource react */
import { DotMatrixLoader } from "@/components/ui/dot-matrix-loader";
import { t } from "../../../../i18n";
import { isActiveWorkSessionStatus, isNeedsAttentionSessionStatus } from "../sidebar/utils";

export function WorkbenchPaneStatus({ status, attentionLabel, showError }: { status?: string; attentionLabel?: string; showError?: boolean }) {
  const error = showError && status === "error";
  const waiting = isNeedsAttentionSessionStatus(status);
  const working = isActiveWorkSessionStatus(status);
  const label = waiting ? attentionLabel ?? t("workspace_list.session_needs_attention") : t("workspace_list.session_streaming");
  return (
    <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground" data-workbench-pane-status={error ? "error" : waiting ? "waiting" : working ? "working" : "idle"}>
      {error ? <span role="status" aria-label={t("session_management.side_chat_status_error")} className="size-2 rounded-full bg-destructive" /> : waiting ? (
        <span role="status" aria-label={label} title={label} className="size-2 rounded-full bg-warning" />
      ) : working ? (
        <DotMatrixLoader label={label} />
      ) : null}
    </span>
  );
}
