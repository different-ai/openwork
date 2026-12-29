/** @jsxImportSource react */
import { useSyncExternalStore } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { markFeatureUsed } from "@/app/lib/den";
import { Button } from "@/components/ui/button";
import { MessageAction } from "@/components/ui/message";
import { t } from "@/i18n";
import { noteTaskOutcomeOffered, readTaskOutcome, reportTaskOutcome, subscribeTaskOutcomes } from "../sync/task-outcome-feedback";

const options = [
  { outcome: "yes", get label() { return t("chat.task_accomplished"); }, Icon: ThumbsUp },
  { outcome: "no", get label() { return t("chat.task_not_accomplished"); }, Icon: ThumbsDown },
] as const;

export function TaskOutcomeFeedback({ scope, assistantId }: { scope: string; assistantId: string }) {
  const reportedOutcome = useSyncExternalStore(subscribeTaskOutcomes, () => readTaskOutcome(scope, assistantId));
  if (reportedOutcome === undefined) return null;

  return (
    <div role="group" aria-label={t("chat.did_this_accomplish_your_task")} className="inline-flex items-center"
      ref={(node) => { if (node) noteTaskOutcomeOffered(scope, assistantId); }}>
      {options.map(({ outcome, label, Icon }) => (
        <MessageAction key={outcome} tooltip={label}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="aria-pressed:bg-muted aria-pressed:text-foreground transition-colors duration-150 ease-out motion-reduce:transition-none"
            aria-label={label}
            aria-pressed={reportedOutcome === outcome}
            onClick={() => {
              if (reportTaskOutcome(scope, assistantId, outcome)) markFeatureUsed("taskOutcomeFeedback");
            }}
          >
            <Icon aria-hidden="true" strokeWidth={1.5} />
          </Button>
        </MessageAction>
      ))}
    </div>
  );
}
