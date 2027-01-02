import { useRef, useState } from "react";
import { z } from "zod";
import { DenApiError, readDenSettings } from "@/app/lib/den";
import { denDashboardUrl } from "@/app/lib/den-dashboard-links";
import { readWebHandoff, writeWebHandoff } from "@/react-app/kernel/web-chat-handoff";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDenAuth } from "@/react-app/kernel/den-auth-context";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { currentWebAccount, monthlyPrice, type WebAccount, type WebSetupDetails } from "@/react-app/kernel/web-setup-context";

type Invite = NonNullable<WebSetupDetails["invitations"]>;

export function inviteRecipients(text: string, me: string) {
  const emails = [...new Set(text.toLowerCase().split(/[,;\s]+/).filter(Boolean))];
  const error = emails.some(email => email === me.trim().toLowerCase()) ? "Leave out your own email address."
    : emails.some(email => email.length > 254 || !z.string().email().safeParse(email).success) ? "Check each email address."
    : emails.length > 10 ? "Invite up to 10 people at a time." : "";
  return { emails, error };
}

export function WebInvitations({ account, info, canBill, refresh, pending }: {
  account: WebAccount; info: Invite; canBill: boolean; refresh: () => void; pending: boolean;
}) {
  const me = useDenAuth().user?.email ?? "";
  const key = `invite:${account.scope}`;
  const [text, setText] = useState(() => readWebHandoff(key, z.string()) ?? "");
  const [notice, setNotice] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<string | null>(null);
  const inFlight = useRef(false);
  const { emails, error } = inviteRecipients(text, me);
  const remaining = info.userLimit === null ? null : Math.max(0, info.userLimit - info.people);
  const over = remaining !== null && (remaining === 0 || emails.length > remaining);
  const permitted = info.additionalMonthly === 0 || (info.additionalMonthly !== null && canBill);
  const quote = JSON.stringify([emails, info.additionalMonthly, info.people, info.userLimit]);
  const paid = !!info.additionalMonthly;
  const confirming = paid && review === quote;
  const change = (value: string) => {
    setText(value);
    setReview(null);
    writeWebHandoff(key, value || null);
  };
  const send = async (confirmed = false) => {
    if (pending || !emails.length || error || over || !permitted || info.additionalMonthly === null || inFlight.current || !currentWebAccount(account)) return;
    if (paid && (!confirming || !confirmed)) {
      setReview(quote);
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setSaved(false);
    setNotice("");
    const todo = [...emails];
    try {
      while (todo.length) {
        const fresh = await account.client.getChatSetup(account.org);
        if (!currentWebAccount(account)) return;
        if (!fresh.invitations || (paid && !fresh.canManageBilling) || fresh.invitations.additionalMonthly !== info.additionalMonthly
          || fresh.invitations.userLimit !== info.userLimit
          || (fresh.invitations.userLimit !== null && fresh.invitations.people + todo.length > fresh.invitations.userLimit)) {
          setNotice("Your workspace plan or available places changed. Review the remaining invitations.");
          return;
        }
        const response = await account.client.inviteChatTeammate(account.org, todo[0], info.additionalMonthly);
        if (!currentWebAccount(account)) return;
        if (response.email.toLowerCase() !== todo[0]) throw new Error("Invitation could not be verified.");
        todo.shift();
        change(todo.join(", "));
        setNotice(todo.length ? `${emails.length - todo.length} of ${emails.length} sent.`
          : emails.length === 1 ? "Invitation sent." : `${emails.length} invitations sent.`);
      }
    } catch (reason) {
      if (!currentWebAccount(account)) return;
      if (reason instanceof DenApiError && reason.code === "invitation_email_failed") {
        setNotice(`Invitation saved for ${todo.shift()}. Email delivery wasn’t confirmed. You can copy the link from Members.`);
        change(todo.join(", "));
        setSaved(true);
      } else if (reason instanceof DenApiError && reason.code === "quote_changed") {
        setNotice("The cost or your permissions changed. Review the remaining invitations.");
      } else if (reason instanceof DenApiError && (reason.code === "member_exists" || reason.code === "invitation_exists")) {
        setNotice(`${todo.shift()} is already a member or has an invitation. Check Members for details.`);
        change(todo.join(", "));
        setSaved(true);
      } else if (reason instanceof DenApiError && (reason.status === 402 || reason.code === "org_limit_reached")) {
        setNotice("There’s no space left on your plan. The remaining addresses are saved here.");
      } else if (reason instanceof DenApiError && reason.code === "invite_email_domain_not_allowed") {
        setNotice("Your workspace only accepts invitations to approved email domains.");
      } else if (reason instanceof DenApiError && reason.status === 403) {
        setNotice("Check that you’re signed in and allowed to invite teammates.");
      } else {
        setNotice("We couldn’t confirm the last invitation. Check Members before trying again.");
        setSaved(true);
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
      setReview(null);
      if (currentWebAccount(account)) refresh();
    }
  };
  if (pending) return <p className="text-sm text-muted-foreground">You can invite teammates after checkout is resolved.</p>;
  const server = readDenSettings().baseUrl;
  return <PublicPart path="session.webSetup.invitation" value={{}}>
    <form className="flex flex-col items-start gap-2" onSubmit={event => { event.preventDefault(); void send(); }}>
      <label className="w-full text-[13px] text-muted-foreground">Email addresses
        <PublicPart path="session.webSetup.addresses" value={{}}>
        <Input type="text" inputMode="email" autoCapitalize="none" autoComplete="off" autoCorrect="off" placeholder="name@company.com"
          className="mt-1 h-11 w-full text-base" value={text} disabled={busy} maxLength={2550}
          onChange={event => { change(event.currentTarget.value); setNotice(""); }} />
        </PublicPart>
      </label>
      {notice && <p role="status" className="text-[13px] [overflow-wrap:anywhere]">{notice}</p>}
      {saved && <PublicPart path="session.webSetup.members" value={{}}>
        <a className="underline underline-offset-4" href={denDashboardUrl(server, "members")} target="_blank" rel="noreferrer">Open Members</a>
      </PublicPart>}
      <p className="text-[13px] leading-5 text-muted-foreground">
        {remaining === null ? "Separate addresses with commas." : `${remaining} ${remaining === 1 ? "place" : "places"} left, counting pending invitations.`}
        {over ? " You can remove addresses or ask an admin for more places."
          : !permitted || info.additionalMonthly === null ? " Ask a billing admin to review the cost before inviting anyone."
          : info.additionalMonthly > 0 && emails.length > 0 ? ` Adding ${emails.length} new ${emails.length === 1 ? "person" : "people"} increases the monthly bill by ${monthlyPrice(info.additionalMonthly * emails.length)} before tax. Pending invitations count.` : ""}
      </p>
      {over && canBill && (info.billingRequired || info.userLimit !== null) && <PublicPart path="session.webSetup.billing" value={{}}>
        <a href={denDashboardUrl(server, "billing")} target="_blank" rel="noreferrer" className="py-2 font-medium underline underline-offset-4">Review your plan in Billing</a>
      </PublicPart>}
      {confirming && permitted && !over ? <>
        <p className="text-[13px] [overflow-wrap:anywhere]">Invite {emails.join(", ")} as {emails.length > 1 ? "members" : "a member"}?</p>
        <PublicPart path="session.webSetup.confirmInvite" value={{}}>
          <Button type="button" className="h-11" disabled={busy} onClick={() => void send(true)}>
            {busy ? "Inviting…" : `Confirm +${monthlyPrice((info.additionalMonthly ?? 0) * emails.length)}/month`}
          </Button>
        </PublicPart>
      </> : <PublicPart path="session.webSetup.invite" value={{}}>
        <Button type="submit" className="h-11" disabled={busy || !emails.length || !!error || over || !permitted}>{busy ? "Inviting…" : paid ? "Review invitations" : emails.length > 1 ? `Invite ${emails.length} people` : "Send invitation"}</Button>
      </PublicPart>}
      {error && <p className="text-[13px] text-muted-foreground">{error}</p>}
    </form>
  </PublicPart>;
}

export function DesktopStep({ refresh, checking, unavailable, connected }: { refresh: () => void; checking: boolean; unavailable: boolean; connected: boolean }) {
  const email = useDenAuth().user?.email;
  const link = new URL("/install", readDenSettings().baseUrl).href;
  const [notice, setNotice] = useState("");
  const [manual, setManual] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setNotice("Link copied. Sign in on your computer to finish.");
    } catch {
      setManual(true);
      setNotice("Select and copy the link below.");
    }
  };
  return <div className="space-y-2">
    <p className="text-[13px] text-muted-foreground">{connected
      ? "You’re signed in on a computer. To use it in chat, turn on Computer sharing for Cloud chats in Settings → Devices, then choose it in chat."
      : "Open this link on your computer and sign in to the same workspace."}</p>
    <div className="flex flex-wrap items-center gap-1">
      <PublicPart path="session.webSetup.copy" value={{ label: "Copy link", invoke: () => void copy() }}>
        {({ label, invoke }) => <Button type="button" className="h-11" onClick={invoke}>{label}</Button>}
      </PublicPart>
      {email && <PublicPart path="session.webSetup.email" value={{ label: "Email myself" }}>
        {({ label }) => <Button nativeButton={false} variant="ghost" className="h-11" render={<a
          href={`mailto:${encodeURIComponent(email)}?subject=OpenWork%20for%20desktop&body=${encodeURIComponent(`Get OpenWork for desktop: ${link}`)}`} />}>{label}</Button>}
      </PublicPart>}
      <PublicPart path="session.webSetup.download" value={{ label: "Check desktop sign-in" }}>
        {({ label }) => <Button type="button" variant="ghost" className="h-11" disabled={checking} onClick={() => {
          setNotice("Waiting for this account to sign in on a computer.");
          refresh();
        }}>{checking ? "Checking…" : label}</Button>}
      </PublicPart>
    </div>
    {unavailable || notice ? <p role="status" className="text-[13px] text-muted-foreground">{unavailable ? "We couldn’t check desktop sign-in. Try again." : connected && !checking ? "Desktop sign-in confirmed." : notice}</p> : null}
    {manual && <PublicPart path="session.webSetup.desktopLink" value={{}}>
      <Input readOnly aria-label="Desktop download link" value={link} onFocus={event => event.currentTarget.select()} />
    </PublicPart>}
  </div>;
}
