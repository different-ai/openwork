/** @jsxImportSource react */
import { useEffect, useId, useState } from "react";
import { LoaderCircle } from "lucide-react";

import { claimSignInReturnDraft, clearSignInReturnTarget } from "@/app/lib/den-sign-in-return";
import { readDenSettings } from "@/app/lib/den";
import { cloudSessionDraftScope } from "../session/sync/draft-store";
import { carrySignInReturnDraft, hasSignedOutDraft } from "./sign-in-return-draft";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { useDenAuth } from "./den-auth-provider";
import { ComposerNoticeCard } from "./gateway-usage-panel";
import { useSignInReturnTarget } from "./sign-in-return";
import { useManualSignInCode } from "./use-manual-sign-in-code";

export function SignInHandoffNotice(props: {
  workspaceId: string | null | undefined;
  sessionId: string | null | undefined;
  hasDraft: boolean;
}) {
  const auth = useDenAuth();
  const target = useSignInReturnTarget();
  const [pasteOpen, setPasteOpen] = useState(false);
  const manual = useManualSignInCode();
  const inputId = useId();
  const attempt = target?.startedAt;
  const { setCode } = manual;
  useEffect(() => {
    setPasteOpen(false);
    setCode("");
  }, [attempt, setCode]);
  const sessionId = props.sessionId ?? null;
  const workspaceId = props.workspaceId ?? null;
  const sameConversation = target?.sessionId === sessionId
    && (!target.workspaceId || !workspaceId || target.workspaceId === workspaceId);
  const identity = auth.verifiedIdentity;
  const scope = cloudSessionDraftScope(identity);
  if (target && sameConversation && target.signedInAt !== null && !target.draftCarried
    && auth.isSignedIn && identity && scope && hasSignedOutDraft(target)) {
    const organization = readDenSettings().activeOrgName?.trim();
    const account = auth.user?.email ?? auth.user?.name ?? t("cloud.this_account");
    return (
      <div role="status" data-testid="sign-in-draft-consent">
        <ComposerNoticeCard icon={null} title={(organization ? t("cloud.move_the_signed_out_draft_to_it", { account, t: t("cloud.in", { organization }) }) : t("cloud.move_the_signed_out_draft_to_it_2", { account }))}>
          <div className="flex flex-wrap items-center gap-1">
            <Button size="sm" onClick={() => {
              if (!carrySignInReturnDraft(identity, { scope, startedAt: target.startedAt })) {
                toast.error(t("cloud.couldnt_move_the_draft_your_signed_out"));
              }
            }}>{t("cloud.move_draft_to_this_account")}</Button>
            <Button size="sm" variant="ghost" onClick={() => claimSignInReturnDraft()}>{t("cloud.keep_draft_signed_out")}</Button>
          </div>
        </ComposerNoticeCard>
      </div>
    );
  }
  const visible = Boolean(
    target
      && target.authUrl
      && target.signedInAt === null
      && !auth.isSignedIn
      && target.sessionId === sessionId
      && (!target.workspaceId || !workspaceId || target.workspaceId === workspaceId),
  );
  if (!visible || !target) return null;

  const detail = target.pendingTurn
    ? t("cloud.your_message_is_saved_and_sends_when")
    : props.hasDraft ? t("cloud.your_draft_is_saved") : undefined;
  const authUrl = target.authUrl;
  const copyLink = () => {
    if (!authUrl) return;
    void navigator.clipboard.writeText(authUrl)
      .then(() => toast.success(t("cloud.sign_in_link_copied")))
      .catch(() => toast.error(t("cloud.couldnt_copy_the_sign_in_link_use")));
  };

  return (
    <div role="status" data-testid="sign-in-handoff-notice">
      <ComposerNoticeCard
        icon={<LoaderCircle className="animate-spin motion-reduce:animate-none" />}
        title={t("extensions.models_waiting")}
        detail={detail}
      >
        <div className="flex flex-wrap items-center gap-1 ps-7">
          {authUrl ? <Button size="sm" variant="outline" onClick={copyLink}>{t("den.copy_signin_link")}</Button> : null}
          <Button size="sm" variant="outline" aria-expanded={pasteOpen}
            onClick={() => setPasteOpen((open) => !open)}>
            {pasteOpen ? t("den.hide_signin_code") : t("den.paste_signin_code")}
          </Button>
          <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => clearSignInReturnTarget()}>{t("common.cancel")}</Button>
        </div>
        {pasteOpen ? (
          <form
            className="flex flex-col gap-1.5 ps-7"
            onSubmit={(event) => {
              event.preventDefault();
              void manual.submit();
            }}
          >
            <label htmlFor={inputId} className="text-xs text-muted-foreground">{t("den.signin_link_label")}</label>
            <div className="flex items-center gap-2">
              <Input
                id={inputId}
                value={manual.code}
                onChange={(event) => manual.setCode(event.currentTarget.value)}
                placeholder={t("den.signin_link_placeholder")}
                disabled={manual.busy}
                autoFocus
                className="h-8 min-w-0 flex-1"
              />
              <Button type="submit" size="sm" disabled={manual.busy || !manual.code.trim()}>
                {manual.busy ? t("den.finishing") : t("den.finish_signin")}
              </Button>
            </div>
            {manual.error ? <p role="alert" className="text-xs text-destructive">{manual.error}</p> : null}
          </form>
        ) : null}
      </ComposerNoticeCard>
    </div>
  );
}
