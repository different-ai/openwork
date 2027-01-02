"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { readLandingAttribution } from "../lib/attribution";
import { isPhoneUserAgent } from "../lib/download-link-email";
import { capturePosthogEvent } from "../lib/posthog-client";

type FormState = "idle" | "loading" | "success" | "error";

type Props = {
  phone?: boolean;
  showBrowserLink?: boolean;
  align?: "start" | "center";
  fallback?: ReactNode;
  className?: string;
};

const CLOUD_URL = "https://app.openworklabs.com";
const failureMessage = "The link could not be emailed. Try again in a moment.";

export function DownloadLinkEmailForm({ phone, showBrowserLink = true, align = "start", fallback, className }: Props) {
  const id = useId();
  const [onPhone, setOnPhone] = useState(phone === true);
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [startedAt] = useState(() => Date.now());
  const [state, setState] = useState<FormState>("idle");
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (phone === undefined) setOnPhone(isPhoneUserAgent(navigator.userAgent));
  }, [phone]);

  if (!onPhone) return <>{fallback ?? null}</>;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setState("loading");
    setErrorMsg("");

    try {
      const response = await fetch("/api/download-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, website, startedAt, attribution: readLandingAttribution() })
      });

      if (!response.ok) {
        const data = await response.json().catch(() => null);
        setState("error");
        setErrorMsg(typeof data?.error === "string" ? data.error : failureMessage);
        return;
      }

      capturePosthogEvent("download_link_requested", { source_path: window.location.pathname });
      setState("success");
    } catch {
      setState("error");
      setErrorMsg(failureMessage);
    }
  };

  const centered = align === "center";

  return (
    <div className={`w-full max-w-[420px] ${centered ? "mx-auto text-center" : ""} ${className ?? ""}`}>
      {state === "success" ? (
        <p role="status" className="text-[15px] leading-[24px] text-[var(--lp-ink)]">
          Link emailed to {email}. Open it on your computer to install OpenWork.
        </p>
      ) : (
        <form onSubmit={handleSubmit} aria-busy={state === "loading"} className={centered ? "text-left" : ""}>
          <div className="hidden" aria-hidden="true">
            <label htmlFor={`${id}-website`}>Website</label>
            <input
              id={`${id}-website`}
              name="website"
              value={website}
              onChange={event => setWebsite(event.target.value)}
              autoComplete="off"
              tabIndex={-1}
            />
          </div>
          <label htmlFor={`${id}-email`} className="mb-2 block text-sm font-medium text-[var(--lp-ink)]">
            Want to try OpenWork Desktop? Email yourself the download link.
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id={`${id}-email`}
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              required
              maxLength={254}
              value={email}
              onChange={event => setEmail(event.target.value)}
              placeholder="you@company.com"
              disabled={state === "loading"}
              aria-describedby={state === "error" ? `${id}-error` : undefined}
              className="min-h-11 w-full min-w-0 flex-1 rounded-lg border border-[var(--lp-border)] bg-white px-4 py-3 text-base text-[var(--lp-ink)] placeholder:text-[var(--lp-muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lp-ink)] disabled:opacity-60"
            />
            <button type="submit" disabled={state === "loading"} className={`${phone ? "lp-pill-secondary" : "lp-pill-primary"} shrink-0 justify-center disabled:opacity-60`}>
              Email me the link
            </button>
          </div>
          <p id={`${id}-error`} role="alert" aria-atomic="true" className="mt-2 text-sm leading-relaxed text-[var(--lp-ink)]">
            {state === "error" ? errorMsg : ""}
          </p>
        </form>
      )}
      {showBrowserLink && (
        <p className="mt-2 text-[13px] text-[var(--lp-muted)]">
          <a href={CLOUD_URL} target="_blank" rel="noreferrer" className="underline underline-offset-4">
            Open in browser instead
          </a>
        </p>
      )}
    </div>
  );
}
