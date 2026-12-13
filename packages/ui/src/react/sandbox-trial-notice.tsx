/** @jsxImportSource react */
type EndedSandboxNoticeProps = {
  state?: "open" | "expired" | "closed" | null;
  className: string;
  title?: string;
  description?: string;
};

export function EndedSandboxNotice({ state, className, title, description }: EndedSandboxNoticeProps) {
  if (state !== "expired" && state !== "closed") return null;

  return (
    <div className={className} role="status" data-testid="ended-sandbox-notice">
      <strong>{title ?? "This sandbox trial has ended."}</strong>{" "}
      {description ?? "Ask a platform admin to reopen it to use its included models."}
    </div>
  );
}
