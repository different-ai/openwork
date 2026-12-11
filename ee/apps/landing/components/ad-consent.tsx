"use client";

import Link from "next/link";
import Script from "next/script";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  LINKEDIN_PARTNER_ID,
  POSTHOG_MEMORY_PERSISTENCE,
  POSTHOG_STORED_PERSISTENCE,
  adConsentCookie,
  adConsentDecision,
  cookieNames,
  expiredCookies,
  isPosthogStorageKey,
  linkedInInsightSnippet,
  noConsentNeededCookie,
  parseStoredPosthogIdentity,
  posthogStartsStored,
  posthogStorageName,
  readAdConsentChoice,
  readCookie,
  readNoConsentNeeded,
  type AdConsentChoice,
} from "../lib/ad-consent";
import { POSTHOG_PROJECT_KEY } from "../lib/posthog-client";

const OpenCookieSettings = createContext<(() => void) | null>(null);

type Region = "pending" | "consent" | "default";

async function fetchRegion(): Promise<Region> {
  try {
    const response = await fetch("/api/ad-consent", { cache: "no-store" });
    if (!response.ok) return "consent";
    const body: unknown = await response.json();
    const needsConsent = body && typeof body === "object" ? Reflect.get(body, "needsConsent") : undefined;
    return needsConsent === false ? "default" : "consent";
  } catch {
    return "consent";
  }
}

function startStoringAnalytics(fromMemory: boolean) {
  const name = posthogStorageName(POSTHOG_PROJECT_KEY);
  const previous = fromMemory
    ? parseStoredPosthogIdentity(readCookie(document.cookie, name) ?? window.localStorage.getItem(name))
    : null;
  try {
    const posthog = window.posthog;
    posthog?.set_config?.({ persistence: POSTHOG_STORED_PERSISTENCE });
    if (!previous) return;
    posthog?.reset?.({ bootstrap: { distinctID: previous.distinctId, isIdentifiedID: previous.identified } });
    posthog?.unregister?.("$last_posthog_reset");
    if (previous.deviceId) posthog?.register?.({ $device_id: previous.deviceId });
  } catch {
    return;
  }
}

function stopStoringAnalytics(removeStored: boolean) {
  try {
    window.posthog?.set_config?.({ persistence: POSTHOG_MEMORY_PERSISTENCE });
  } catch {
  }
  if (!removeStored) return;
  for (const name of cookieNames(document.cookie).filter(isPosthogStorageKey)) {
    for (const expired of expiredCookies(name, window.location.hostname)) document.cookie = expired;
  }
  for (const store of [window.localStorage, window.sessionStorage]) {
    for (const key of Object.keys(store).filter(isPosthogStorageKey)) store.removeItem(key);
  }
}

export function AdConsentProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  if (!enabled) return <>{children}</>;
  return <AdConsent>{children}</AdConsent>;
}

function AdConsent({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<AdConsentChoice | null>(null);
  const [region, setRegion] = useState<Region>("pending");
  const [reopened, setReopened] = useState(false);
  const posthogStored = useRef(false);

  useEffect(() => {
    posthogStored.current = posthogStartsStored(document.cookie);
    const stored = readAdConsentChoice(document.cookie);
    setChoice(stored);
    if (readNoConsentNeeded(document.cookie)) {
      setRegion("default");
      return;
    }
    if (stored) return;
    let active = true;
    void fetchRegion().then(next => {
      if (next === "default") document.cookie = noConsentNeededCookie(window.location.protocol === "https:");
      if (active) setRegion(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const known = choice !== null || region !== "pending";
  const decision = known
    ? adConsentDecision({ choice, needsConsent: region !== "default" })
    : { loadTag: false, storeAnalytics: false, showBanner: false };

  useEffect(() => {
    if (!known) return;
    if (decision.storeAnalytics) startStoringAnalytics(!posthogStored.current);
    else stopStoringAnalytics(choice === "rejected");
    posthogStored.current = decision.storeAnalytics;
  }, [known, decision.storeAnalytics, choice]);

  const choose = (next: AdConsentChoice) => {
    document.cookie = adConsentCookie(next, window.location.protocol === "https:");
    setChoice(next);
    setReopened(false);
  };

  return (
    <OpenCookieSettings.Provider value={() => setReopened(true)}>
      {children}
      {decision.loadTag ? (
        <Script
          id="linkedin-insight"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{ __html: linkedInInsightSnippet(LINKEDIN_PARTNER_ID) }}
        />
      ) : null}
      {decision.showBanner || reopened ? <ConsentBanner onChoose={choose} /> : null}
    </OpenCookieSettings.Provider>
  );
}

const choiceButton =
  "inline-flex h-9 items-center justify-center rounded-lg border border-[var(--lp-border)] bg-[var(--lp-page)] px-3 text-[13px] font-medium text-[var(--lp-ink)] transition-colors duration-150 hover:bg-[var(--lp-tonal)]";

function ConsentBanner({ onChoose }: { onChoose: (choice: AdConsentChoice) => void }) {
  return (
    <section
      aria-label="Cookie consent"
      className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-50 rounded-xl bg-[var(--lp-page)] p-4 shadow-[0_0_0_1px_rgba(1,22,39,0.08),0_12px_32px_-12px_rgba(1,22,39,0.24)] sm:inset-x-auto sm:left-5 sm:bottom-5 sm:w-[380px]"
    >
      <p className="text-[13px] leading-5 text-[var(--lp-body)]">
        We&apos;d like to use cookies to understand how people use our site (PostHog) and to measure our ads (LinkedIn).{" "}
        <Link href="/privacy" className="text-[var(--lp-ink)] underline underline-offset-4">
          Privacy policy
        </Link>
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button type="button" onClick={() => onChoose("accepted")} className={choiceButton}>
          Accept
        </button>
        <button type="button" onClick={() => onChoose("rejected")} className={choiceButton}>
          Reject
        </button>
      </div>
    </section>
  );
}

export function CookieSettingsButton({ className }: { className?: string }) {
  const open = useContext(OpenCookieSettings);
  if (!open) return null;
  return (
    <button type="button" onClick={open} className={className}>
      Cookie settings
    </button>
  );
}
