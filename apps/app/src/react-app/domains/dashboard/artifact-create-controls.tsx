import { MessageSquare, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ARTIFACT_ROUTE_WAIT, artifactConversationNotice, type ArtifactConversationState } from "./artifact-conversation";

export function artifactCreatePresentation(state: ArtifactConversationState, blocker: string | null, disabled: boolean) {
  const opensExisting = state === "handoff" || state === "created";
  return {
    disabled: disabled || Boolean(blocker) || state === "creating" || state === "unknown",
    opensExisting,
    status: state === "unknown" ? null : blocker ?? (state === "waiting" ? ARTIFACT_ROUTE_WAIT : null),
    notice: state === "unknown" || !blocker ? artifactConversationNotice(state) : null,
  };
}

type Presentation = ReturnType<typeof artifactCreatePresentation>;

export function ArtifactCreateButton({ presentation, placement, onClick }: {
  presentation: Presentation; placement: "header" | "empty"; onClick: () => void;
}) {
  const header = placement === "header";
  const label = presentation.opensExisting ? "Open conversation" : header ? "New artifact" : "Create an artifact";
  const Icon = presentation.opensExisting ? MessageSquare : Plus;
  return <Button size="sm" variant={header ? "default" : "ghost"} className={header ? undefined : "mt-3"} disabled={presentation.disabled} onClick={onClick}>
    {header ? <Icon aria-hidden="true" className="size-4" /> : null}{label}
  </Button>;
}

export function ArtifactCreateNotice({ presentation }: { presentation: Presentation }) {
  return presentation.status ? <p role="status" className="mb-4 text-sm text-muted-foreground">{presentation.status}</p>
    : presentation.notice ? <p role="alert" className="mb-4 text-sm text-destructive">{presentation.notice}</p> : null;
}
