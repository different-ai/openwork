"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ReauthDialog } from "../../_components/reauth-dialog";
import { DenButton, buttonVariants } from "../../_components/ui/button";
import { DenInput } from "../../_components/ui/input";
import { getUser, getErrorMessage, requestJson } from "../../_lib/den-flow";
import { getDesktopHandoffGrant } from "../../_lib/desktop-handoff";

function DesktopReauth() {
  const params = useSearchParams();
  const nonce = params.get("nonce") ?? "";
  const [identity, setIdentity] = useState<URLSearchParams | null>(null);
  useEffect(() => { setIdentity(new URLSearchParams(window.location.hash.slice(1))); }, [nonce]);
  const userId = identity?.get("userId") ?? "";
  const organizationId = identity?.get("orgId") || null;
  const [email, setEmail] = useState("");
  const [emailInput, setEmailInput] = useState("");
  const [loadingSession, setLoadingSession] = useState(true);
  const [cancelled, setCancelled] = useState(false);
  const [link, setLink] = useState("");
  const [sent, setSent] = useState(false);
  const returnUrl = identity?.get("returnUrl") || null;
  const ssoSlug = identity?.get("ssoSlug") || null;
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!userId) return;
    let active = true;
    setLoadingSession(true);
    void requestJson("/api/auth/get-session", { method: "GET" }).then((result) => {
      const currentUser = getUser(result.payload);
      if (active && result.response.ok && currentUser?.id === userId) setEmail(currentUser.email);
    }).catch(() => {
    }).finally(() => { if (active) setLoadingSession(false); });
    return () => { active = false; };
  }, [userId]);
  const user = useMemo(() => ({ id: userId, email, name: null, authProviders: ["email", "google", "github"] }), [userId, email]);
  const valid = /^[a-f0-9-]{36}$/i.test(nonce) && Boolean(userId);

  async function verified() {
    const me = await requestJson("/api/auth/get-session", { method: "GET" });
    if (!me.response.ok || !getUser(me.payload)) throw new Error("Your browser session could not be confirmed. Try verification again.");
    if (getUser(me.payload)?.id !== userId) throw new Error(`Sign in as ${email} to continue.`);
    const handoff = (confirmed: boolean) => requestJson("/api/auth/desktop-handoff", {
      method: "POST",
      body: JSON.stringify(returnUrl ? { returnUrl, confirmed } : { desktopScheme: "openwork" }),
    });
    let result = await handoff(false);
    const challenge = result.payload;
    if (returnUrl && result.response.status === 409 && challenge && typeof challenge === "object"
      && "error" in challenge && challenge.error === "confirmation_required"
      && "returnHost" in challenge && typeof challenge.returnHost === "string") {
      if (!window.confirm(`Confirm your identity for ${challenge.returnHost}?`)) {
        setCancelled(true);
        return;
      }
      result = await handoff(true);
    }
    if (!result.response.ok) throw new Error(getErrorMessage(result.payload, "Could not return verification to OpenWork. Try again."));
    const grant = getDesktopHandoffGrant(result.payload, null);
    if (!grant) throw new Error("Could not create a verification link. Try again.");
    if (returnUrl) {
      const approved = result.payload;
      if (!approved || typeof approved !== "object" || !("returnUrl" in approved) || approved.returnUrl !== returnUrl
        || !window.opener || window.opener.closed) {
        throw new Error("Return to OpenWork and start verification again.");
      }
      const target = new URL(returnUrl);
      if (target.pathname !== "/signin" || target.protocol !== "https:") throw new Error("The return address is invalid.");
      window.opener.postMessage({ type: "openwork:organization-verified", nonce, grant }, target.origin);
      setSent(true);
      return;
    }
    const returned = new URL("openwork://den-reauth");
    returned.searchParams.set("nonce", nonce);
    returned.searchParams.set("grant", grant);
    setLink(returned.toString());
  }

  return <div className="den-page flex min-h-screen items-center justify-center p-6">
    <div className="den-frame grid w-full max-w-[520px] gap-4 p-6">
      <h1 className="den-title-lg">{link || sent ? "Return to OpenWork" : "Confirm your identity"}</h1>
      {!identity ? <p>Loading security check…</p> : !valid ? <p>Open verification from OpenWork to start a new security check.</p>
        : loadingSession ? <p>Checking your browser session…</p>
        : cancelled ? <><p>Verification cancelled. Return to OpenWork.</p><DenButton onClick={() => { setEmail(""); setCancelled(false); }}>Try verification again</DenButton></>
        : !email ? <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); setEmail(emailInput.trim()); }}>
          <p>Enter the email you use in OpenWork to continue verification.</p>
          <label className="grid gap-2"><span>OpenWork email</span><DenInput type="email" autoComplete="email" required value={emailInput} onChange={(event) => setEmailInput(event.target.value)} /></label>
          <DenButton type="submit">Continue</DenButton>
        </form>
        : sent ? <p>Verification sent. You can close this window.</p>
        : link ? <>
          <p>Return to OpenWork to continue. If the app doesn’t open, paste this link into the verification dialog.</p>
          <a className={buttonVariants()} href={link}>Return to OpenWork</a>
          <DenInput aria-label="Verification link" readOnly value={link} onFocus={(event) => event.target.select()} />
          <DenButton variant="secondary" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true)).catch(() => setCopied(false))}>{copied ? "Copied" : "Copy verification link"}</DenButton>
        </> : <p>Complete the security check to return to OpenWork.</p>}
    </div>
    <ReauthDialog ssoSlug={ssoSlug} open={valid && !loadingSession && Boolean(email) && !cancelled && !link && !sent} user={user} orgContext={null} organizationId={organizationId} onCancel={() => setCancelled(true)} onVerified={verified}
      title="Confirm your identity" description="After verification, return to OpenWork to continue." />
  </div>;
}

export default function DesktopReauthPage() {
  return <Suspense fallback={<p>Loading security check…</p>}><DesktopReauth /></Suspense>;
}
