/** @jsxImportSource react */
type EndedSandboxNoticeProps = {
  state?: "open" | "expired" | "closed" | null;
  className: string;
  title?: string;
  detail?: string;
};

export function EndedSandboxNotice({
  state,
  className,
  title = "This sandbox trial has ended.",
  detail = "Ask a platform admin to reopen it to use its included models.",
}: EndedSandboxNoticeProps) {
  if (state !== "expired" && state !== "closed") return null;

  return (
    <div className={className} role="status" data-testid="ended-sandbox-notice">
      <strong>{title}</strong>{" "}
      {detail}
    </div>
  );
}
