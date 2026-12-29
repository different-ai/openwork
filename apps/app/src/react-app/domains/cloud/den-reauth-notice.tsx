import { useEffect, useRef, useState } from "react";
import { createDenClient, readDenSettings, writeDenSettings } from "@/app/lib/den";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import { deepLinkBridgeEvent, type DeepLinkBridgeDetail } from "@/app/lib/deep-link-bridge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDenAuth } from "./den-auth-provider";
import { tryOpenBrowserAuthUrl } from "./open-browser-auth";
import { t } from "@/i18n";

export function DenReauthNotice({ organizationSettings = false, ssoSlug, onVerified, onCancel, title = t("cloud.confirm_your_identity_to_share_artifacts"), description = t("cloud.verify_in_your_browser_then_return_here") }: {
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
    if (!user) { setError(t("cloud.your_account_could_not_be_confirmed_cancel")); return; }
    let returned: URL;
    try { returned = new URL(value.trim()); }
    catch { setError(t("cloud.paste_the_verification_link_from_your_browser")); return; }
    if (returned.protocol !== "openwork:" || returned.hostname !== "den-reauth" || returned.searchParams.get("nonce") !== nonce) {
      setError(t("cloud.this_link_belongs_to_another_security_check"));
      return;
    }
    const grant = returned.searchParams.get("grant");
    if (!grant) { setError(t("cloud.this_verification_link_is_incomplete_open")); return; }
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
        throw new Error(t("cloud.your_account_or_workspace_changed_cancel_and"));
      }
    };
    try {
      ensureCurrent();
      const exchange = await createDenClient(settings).exchangeDesktopHandoff(grant);
      if (!exchange.token || exchange.user?.id !== user.id) {
        throw new Error(t("cloud.sign_in_as_to_continue", { email: user.email }));
      }
      const client = createDenClient({ ...settings, token: exchange.token });
      const verifiedUser = await client.getSession();
      if (verifiedUser.id !== user.id) throw new Error(t("cloud.sign_in_as_to_continue", { email: user.email }));
      ensureCurrent();
      await completeRef.current(client, () => {
        if (isCurrentSession()) writeDenSettings({ ...readDenSettings(), authToken: exchange.token }, { persistBootstrap: false });
      }, exchange.token);
    } catch (cause) {
      if (active.current) setError(cause instanceof Error ? cause.message : t("cloud.could_not_confirm_your_identity_try_again"));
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
        if (!popup.current) setError(t("cloud.allow_pop_ups_for_this_site_and"));
        return;
      }
      void tryOpenBrowserAuthUrl(url.toString()).then((opened) => {
        if (!opened) setError(t("cloud.your_browser_could_not_open_copy_the"));
      });
    }}>{t("cloud.verify_in_browser")}</Button>
    {!web && <><details className="text-sm">
      <summary className="cursor-pointer">{t("cloud.browser_didnt_open")}</summary>
      <Input aria-label={t("cloud.verification_address")} readOnly value={url.toString()} onFocus={(event) => event.target.select()} className="mt-2" />
    </details>
    <label className="block space-y-2 text-sm">
      <span>{t("cloud.or_paste_your_verification_link")}</span>
      <Input value={link} onChange={(event) => setLink(event.target.value)} disabled={busy} autoComplete="off" />
    </label></>}
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{t("cloud.cancel_verification")}</Button>
      {!web && <Button type="button" disabled={busy || !link.trim()} onClick={() => void finish(link)}>{busy ? t("cloud.confirming") : organizationSettings ? t("cloud.confirm_and_continue") : t("cloud.confirm_and_share")}</Button>}
    </div>
  </div>;
}
