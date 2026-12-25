import { useState } from "react";
import { createDenClient, readDenSettings } from "@/app/lib/den";
import { autoAccessRefreshEvent } from "@/app/lib/inference-access";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";

export function FreeEmailVerification({ email }: { email: string }) {
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [verified, setVerified] = useState(false);

  async function submit(send: boolean) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    const settings = readDenSettings();
    const client = createDenClient({ ...settings, token: settings.authToken });
    try {
      if (send) {
        await client.sendAccountVerificationCode(email);
        setSent(true);
        setCode("");
        setMessage(t("cloud.code_sent_to", { email }));
      } else {
        await client.verifyAccountEmail(email, code.trim());
        setVerified(true);
        window.dispatchEvent(new Event(autoAccessRefreshEvent));
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t("cloud.verification_failed_try_again"));
    } finally {
      setBusy(false);
    }
  }

  if (verified) return <span role="status">{t("cloud.email_verified_you_can_retry_your_request")}</span>;
  return <div className="flex flex-wrap items-center gap-2">
    {sent && <Input aria-label={t("cloud.six_digit_email_code")} autoComplete="one-time-code" inputMode="numeric"
      maxLength={6} value={code} onChange={event => setCode(event.target.value)} className="w-28" />}
    {sent && <Button type="button" size="xs" disabled={busy || !/^\d{6}$/.test(code)} onClick={() => void submit(false)}>{t("cloud.verify_code")}</Button>}
    <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void submit(true)}>
      {sent ? t("cloud.resend_code") : t("cloud.email_me_a_code")}
    </Button>
    <span role="status" className="text-xs">{message}</span>
  </div>;
}
