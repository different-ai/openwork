import { useContext } from "react";
import { ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { slackReview } from "@/react-app/kernel/web-chat-handoff";
import { HostedAccountContext, useWebSetup } from "@/react-app/kernel/web-setup-context";
import { shareKey, SlackShare } from "./web-slack-review";
import { WebFileTask, type ContinueFileTask } from "./web-file-task";

export function SetupEntry({ sessionId, onOpen, fileTask }: {
  sessionId?: string; onOpen?: () => void; fileTask?: { messageId: string; resume: ContinueFileTask };
}) {
  const setup = useWebSetup();
  const account = useContext(HostedAccountContext);
  if (sessionId && setup?.sessionId === sessionId && fileTask) {
    return <WebFileTask key={fileTask.messageId} account={setup} sessionId={sessionId} {...fileTask} />;
  }
  if (account && sessionId && slackReview(shareKey(account.scope, sessionId))) {
    return <SlackShare key={account.scope + sessionId} account={account} sessionId={sessionId} />;
  }
  if (!setup || (sessionId && (!setup.suggestSetup || setup.sessionId !== sessionId))) return null;
  return <div className={cn("flex items-center", sessionId && "mx-2")}>
    <PublicPart path="session.webSetup.open" value={{ label: sessionId ? "Continue setup" : "Get set up", invoke: () => { onOpen?.(); setup.open("setup"); } }}>
      {({ label, invoke }) => <Button type="button" variant="ghost" className="h-11 min-w-0 grow justify-start gap-2 px-2.5 text-[13px] text-muted-foreground" onClick={invoke}>
        <span className="grow text-start">{label}</span><ChevronRight aria-hidden="true" className="size-4" />
      </Button>}
    </PublicPart>
    {sessionId && <PublicPart path="session.webSetup.hide" value={{ label: "Hide setup reminder", invoke: setup.hide }}>
      {({ label, invoke }) => <Button type="button" variant="ghost" className="size-11 text-muted-foreground" aria-label={label} onClick={invoke}><X className="size-4" /></Button>}
    </PublicPart>}
  </div>;
}
