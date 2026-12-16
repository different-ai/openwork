import { useEffect, useRef, useState } from "react";
import { createDenClient, readDenSettings, writeDenSettings } from "@/app/lib/den";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { deepLinkBridgeEvent, type DeepLinkBridgeDetail } from "@/app/lib/deep-link-bridge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDenAuth } from "./den-auth-provider";
import { tryOpenBrowserAuthUrl } from "./open-browser-auth";

export function DenReauthNotice({ organizationSettings = false, ssoSlug, onVerified, onCancel, title = "Confirm your identity to share artifacts", description = "Verify in your browser, then return here. Your selected artifacts and teammate’s email will be kept." }: {
  onVerified: (client: ReturnType<typeof createDenClient>, commitSession: () => void, token: string) => Promise<void>;
  onCancel: () => void;
  organizationSettings?: boolean;
  ssoSlug?: string;
  title?: string;
  description?: string;
}) {
  const auth = useDenAuth();
  const [user] = useState(auth.user);
  const [settings] = useState(readDenSettings);
  const [nonce] = useState(() => crypto.randomUUID());
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const popup = useRef<Window | null>(null);
  const web = organizationSettings && !isDesktopRuntime() && window.location.protocol === "https:";
  const active = useRef(true);
  const exchanging = useRef(false);
  const completeRef = useRef(onVerified);
  completeRef.current = onVerified;

  const url = new URL("/reauth/desktop", settings.baseUrl);
  url.searchParams.set("nonce", nonce);
  const identity = new URLSearchParams({ userId: user?.id ?? "" });
  if (settings.activeOrgId) identity.set("orgId", settings.activeOrgId);
  if (ssoSlug) identity.set("ssoSlug", ssoSlug);
  if (web) identity.set("returnUrl", new URL("/signin", window.location.origin).href);
  url.hash = identity.toString();

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  async function finish(value: string) {
    if (exchanging.current || !active.current) return;
    if (!user) { setError("Your account could not be confirmed. Cancel and try again."); return; }
    let returned: URL;
    try { returned = new URL(value.trim()); }
    catch { setError("Paste the verification link from your browser."); return; }
    if (returned.protocol !== "openwork:" || returned.hostname !== "den-reauth" || returned.searchParams.get("nonce") !== nonce) {
      setError("This link belongs to another security check. Open verification again for a new link.");
      return;
    }
    const grant = returned.searchParams.get("grant");
    if (!grant) { setError("This verification link is incomplete. Open verification again."); return; }
    exchanging.current = true;
    setBusy(true);
    setError(null);
    const isCurrentSession = () => {
      const current = readDenSettings();
      return current.baseUrl === settings.baseUrl && current.apiBaseUrl === settings.apiBaseUrl
        && current.authToken === settings.authToken && current.activeOrgId === settings.activeOrgId;
    };
    const ensureCurrent = () => {
      if (!active.current || !isCurrentSession()) {
        throw new Error("Your account or workspace changed. Cancel and try again.");
      }
    };
    try {
      ensureCurrent();
      const exchange = await createDenClient(settings).exchangeDesktopHandoff(grant);
      if (!exchange.token || exchange.user?.id !== user.id) {
        throw new Error(`Sign in as ${user.email} to continue.`);
      }
      const client = createDenClient({ ...settings, token: exchange.token });
      const verifiedUser = await client.getSession();
      if (verifiedUser.id !== user.id) throw new Error(`Sign in as ${user.email} to continue.`);
      ensureCurrent();
      await completeRef.current(client, () => {
        if (isCurrentSession()) writeDenSettings({ ...readDenSettings(), authToken: exchange.token }, { persistBootstrap: false });
      }, exchange.token);
    } catch (cause) {
      if (active.current) setError(cause instanceof Error ? cause.message : "Could not confirm your identity. Try again.");
    } finally {
      exchanging.current = false;
      if (active.current) setBusy(false);
    }
  }

  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    const receive = (event: Event) => {
      const { urls } = (event as CustomEvent<DeepLinkBridgeDetail>).detail;
      for (const value of urls) {
        try {
          const returned = new URL(value);
          if (returned.protocol === "openwork:" && returned.hostname === "den-reauth" && returned.searchParams.get("nonce") === nonce) {
            void finishRef.current(value);
          }
        } catch {}
      }
    };
    const receiveWeb = (event: MessageEvent<unknown>) => {
      if (!popup.current || event.source !== popup.current || event.origin !== new URL(settings.baseUrl).origin) return;
      const { data } = event;
      if (!data || typeof data !== "object" || !("type" in data) || data.type !== "openwork:organization-verified"
        || !("nonce" in data) || data.nonce !== nonce || !("grant" in data) || typeof data.grant !== "string") return;
      const result = new URL("openwork://den-reauth");
      result.searchParams.set("nonce", nonce);
      result.searchParams.set("grant", data.grant);
      popup.current.close();
      popup.current = null;
      void finishRef.current(result.href);
    };
    if (web) window.addEventListener("message", receiveWeb);
    else window.addEventListener(deepLinkBridgeEvent, receive);
    return () => {
      window.removeEventListener(deepLinkBridgeEvent, receive);
      window.removeEventListener("message", receiveWeb);
      popup.current?.close();
    };
  }, [nonce, web, settings.baseUrl]);

  return <div className="space-y-3 rounded-lg border p-4">
    <p className="text-sm font-medium">{title}</p>
    <p className="text-sm text-muted-foreground">{description}</p>
    <Button type="button" disabled={busy || !user} onClick={() => {
      setError(null);
      if (web) {
        popup.current?.close();
        popup.current = window.open(url.toString(), "_blank", "popup,width=520,height=720");
        if (!popup.current) setError("Allow pop-ups for this site and try again.");
        return;
      }
      void tryOpenBrowserAuthUrl(url.toString()).then((opened) => {
        if (!opened) setError("Your browser could not open. Copy the verification address below into your browser.");
      });
    }}>Verify in browser</Button>
    {!web && <><details className="text-sm">
      <summary className="cursor-pointer">Browser didn’t open?</summary>
      <Input aria-label="Verification address" readOnly value={url.toString()} onFocus={(event) => event.target.select()} className="mt-2" />
    </details>
    <label className="block space-y-2 text-sm">
      <span>Or paste your verification link</span>
      <Input value={link} onChange={(event) => setLink(event.target.value)} disabled={busy} autoComplete="off" />
    </label></>}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>Cancel verification</Button>
      {!web && <Button type="button" disabled={busy || !link.trim()} onClick={() => void finish(link)}>{busy ? "Confirming…" : organizationSettings ? "Confirm and continue" : "Confirm and share"}</Button>}
    </div>
  </div>;
}
