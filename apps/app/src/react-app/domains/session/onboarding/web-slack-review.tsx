import { useCallback, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import type { SlackReviewResponse } from "@openwork/types/den/remote-sessions";
import { DenApiError } from "@/app/lib/den";
import { slackReview, writeWebHandoff } from "@/react-app/kernel/web-chat-handoff";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cloudEngineScope } from "@/react-app/kernel/cloud-engine";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { workspaceSessionRoute } from "@/react-app/shell/workspace-routes";
import { getSessionDraft, saveSessionDraft } from "../sync/draft-store";
import { WebApps } from "./web-setup-apps";
import { currentWebAccount, type WebAccount } from "@/react-app/kernel/web-setup-context";

export const shareKey = (scope: string, chat: string) => `slack:${scope}:${chat}`;
const uncertain = "Check the original Slack DM. Delivery couldn’t be confirmed, so we won’t send a second copy.";

export function WebSlackReview({ account }: { account: WebAccount | null }) {
  const id = account && slackReview();
  if (!account || !id) return null;
  return <PublicPart path="session.webSetup.slack" value={{}}>
    <Review key={account.scope + id} account={account} eventId={id} />
  </PublicPart>;
}

function Review({ account, eventId }: { account: WebAccount; eventId: string }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { scope, org, client } = account;
  const review = useQuery({
    queryKey: ["den", "slack-review", scope, eventId], enabled: open, retry: false, gcTime: 0,
    queryFn: ({ signal }) => client.reviewSlackRequest(org, { intent: "review", eventId }, signal),
  });
  const refresh = useCallback(() => { void review.refetch(); }, [review.refetch]);
  const entry = review.isError ? undefined : review.data;
  const close = () => {
    writeWebHandoff("slack", null);
    setOpen(false);
  };
  const begin = async () => {
    if (entry?.state !== "ready" || busy || !currentWebAccount(account)) return;
    setBusy(true);
    setError("");
    try {
      const { sessionId, text } = entry;
      const workspace = cloudEngineScope(org);
      const created = await client.createCloudChat(org, { sessionId, title: "Request from Slack" });
      if (created.sessionId !== sessionId || !currentWebAccount(account) || slackReview() !== eventId) return;
      const { runs } = await client.getCloudChatRuns(org, sessionId);
      if (!currentWebAccount(account) || slackReview() !== eventId) return;
      const key = shareKey(scope, sessionId);
      if (!runs.length && !slackReview(key) && text && !getSessionDraft(scope, workspace, sessionId)?.text) {
        if (saveSessionDraft(scope, workspace, sessionId, { text, mode: "prompt" }).status !== "saved") throw new Error("storage");
      }
      if (!writeWebHandoff(key, eventId)) throw new Error("storage");
      close();
      navigate(workspaceSessionRoute(workspace, sessionId));
    } catch {
      setError("Couldn’t open this chat. Check your connection and browser storage, then try again.");
    } finally { setBusy(false); }
  };
  return <PublicPart path="session.webSetup.slackReview" value={{}}>
    <Dialog open={open} onOpenChange={value => { if (!value && !busy) close(); }}>
      <DialogContent showCloseButton={false} initialFocus={false} className="max-h-[90dvh] overflow-y-auto p-5 text-sm">
        <DialogTitle>Request from Slack</DialogTitle>
        {review.isPending ? <p role="status">Checking your Slack account…</p>
          : entry?.state === "connect" ? <>
            <p>Connect the Slack account you used for this DM, then check again.</p>
            <WebApps account={account} expanded={false} canManage={false} onlyConnectionId={entry.connectionId}
              expand={refresh} close={refresh} library={refresh} refresh={refresh} />
          </> : entry?.state === "ready" ? <>
            <p className="max-h-[34dvh] overflow-y-auto whitespace-pre-wrap rounded-xl bg-muted p-3 [overflow-wrap:anywhere]">{entry.text}</p>
            {entry.hasFiles && <p>Attach the original files in chat before sending. Files stay in Slack until you add them.</p>}
            <p>Review and edit your message in a private chat. You choose whether to share the answer back to this DM.</p>
            {error && <p role="alert">{error}</p>}
            <PublicPart path="session.webSetup.slackOpen" value={{}}>
              <Button type="button" className="h-11" disabled={busy || review.isFetching} onClick={() => void begin()}>
                {busy ? "Opening…" : "Review in chat"}
              </Button>
            </PublicPart>
          </> : entry?.state === "sent" ? <p>Shared in your original Slack DM.</p>
          : entry?.state === "uncertain" ? <p>{uncertain}</p>
          : <p role="alert">This request may have expired or belong to another workspace. Open the workspace connected to Slack and try the link again.</p>}
        {(!entry || entry.state === "connect") && <PublicPart path="session.webSetup.slackCheck" value={{}}>
          <Button type="button" variant="outline" className="h-11" disabled={review.isFetching} onClick={refresh}>Check Slack account</Button>
        </PublicPart>}
        <PublicPart path="session.webSetup.slackSkip" value={{}}>
          <Button type="button" variant="ghost" className="h-11" disabled={busy} onClick={close}>Skip</Button>
        </PublicPart>
      </DialogContent>
    </Dialog>
  </PublicPart>;
}

export function SlackShare({ account, sessionId }: { account: WebAccount; sessionId: string }) {
  const key = shareKey(account.scope, sessionId);
  const eventId = slackReview(key);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<SlackReviewResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  if (!eventId) return null;
  const act = async (reply?: string) => {
    if (lock.current || !currentWebAccount(account) || slackReview(key) !== eventId) return;
    lock.current = true;
    setBusy(true);
    setVisible(true);
    setError("");
    try {
      const next = await account.client.reviewSlackRequest(account.org, reply
        ? { intent: "share", eventId, sessionId, reply } : { intent: "preview", eventId, sessionId });
      if (currentWebAccount(account) && slackReview(key) === eventId) setState(next);
    } catch (reason) {
      setState(null);
      setError(reason instanceof DenApiError && reason.status === 409 ? "The answer changed. Review it again before sharing."
        : reason instanceof DenApiError && reason.status === 404 ? "The Slack link expired or your access changed."
        : reply ? "Check the original DM before trying again." : "Couldn’t load a preview. Try again.");
    } finally { lock.current = false; setBusy(false); }
  };
  const close = () => {
    if (lock.current) return;
    if (state?.state === "sent" || state?.state === "uncertain") writeWebHandoff(key, null);
    setState(null);
    setVisible(false);
  };
  return <PublicPart path="session.webSetup.slackShare" value={{}}>
    <div className="mx-2">
      <PublicPart path="session.webSetup.slackPreview" value={{}}>
        <Button variant="ghost" className="h-11" type="button" onClick={() => void act()}>Review for Slack</Button>
      </PublicPart>
      <Dialog open={visible} onOpenChange={value => { if (!value) close(); }}>
        <DialogContent showCloseButton={false} className="max-h-[90dvh] overflow-y-auto p-5 text-sm">
          <DialogTitle>Share to your original Slack DM</DialogTitle>
          {busy ? <p role="status">{state ? "Sharing…" : "Checking the answer…"}</p>
            : state?.state === "preview" ? <>
              <p className="max-h-[40dvh] overflow-y-auto whitespace-pre-wrap rounded-xl bg-muted p-3 [overflow-wrap:anywhere]">{state.text}</p>
              <p>OpenWork will post this text only. Files and chat history stay here.</p>
              <PublicPart path="session.webSetup.slackConfirm" value={{}}>
                <Button type="button" className="h-11" onClick={() => void act(state.reply)}>Share to Slack</Button>
              </PublicPart>
            </> : <p role="status">{state?.state === "sent" ? "Shared in your original Slack DM." : state?.state === "uncertain" ? uncertain : error}</p>}
          <PublicPart path="session.webSetup.slackCancel" value={{}}>
            <Button variant="ghost" className="h-11" type="button" disabled={busy} onClick={close}>Back to chat</Button>
          </PublicPart>
        </DialogContent>
      </Dialog>
    </div>
  </PublicPart>;
}
