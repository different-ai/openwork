"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import {
  appendAttributionToCloudUrl,
  captureLandingAttribution,
  readLandingAttribution,
} from "../lib/attribution";
import { capturePosthogEvent, readPosthogDistinctId } from "../lib/posthog-client";
import { phoneOnboarding } from "../lib/phone-onboarding";

const CLOUD_ORIGIN = "https://app.openworklabs.com";

function isCalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "cal.com" || host.endsWith(".cal.com");
}

export function LandingAnalytics() {
  const pathname = usePathname();

  useEffect(() => {
    captureLandingAttribution();
  }, [pathname]);

  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;

      const rawHref = anchor.getAttribute("href")?.trim();
      if (!rawHref || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:") || rawHref.startsWith("javascript:")) {
        return;
      }

      let url: URL;
      try {
        url = new URL(rawHref, window.location.origin);
      } catch {
        return;
      }

      const sourcePath = window.location.pathname;
      const label = (anchor.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 80);

      if (url.origin === CLOUD_ORIGIN || url.origin === phoneOnboarding.href) {
        const attribution = readLandingAttribution();
        const decorated = appendAttributionToCloudUrl(url.toString(), attribution, readPosthogDistinctId());
        if (decorated !== anchor.href) {
          anchor.href = decorated;
        }
        if (url.pathname.startsWith("/dashboard/") || url.pathname === "/organization") return;
        capturePosthogEvent("cloud_signup_clicked", {
          source_path: sourcePath,
          target_path: url.pathname,
          cta_label: label,
        });
        return;
      }

      if (
        isCalHost(url.hostname) ||
        (url.protocol === "https:" && url.href === process.env.NEXT_PUBLIC_CAL_URL) ||
        (url.origin === window.location.origin && url.pathname === "/enterprise" && url.hash === "#book")
      ) {
        capturePosthogEvent("book_demo_clicked", {
          source_path: sourcePath,
          target_host: url.hostname,
          target_path: `${url.pathname}${url.hash}`,
          cta_label: label,
        });
        return;
      }

      if (
        url.hostname.toLowerCase() === "github.com" &&
        url.pathname.startsWith("/different-ai/openwork") &&
        !url.pathname.includes("/releases/download/")
      ) {
        capturePosthogEvent("github_clicked", {
          source_path: sourcePath,
          target_path: url.pathname,
          cta_label: label,
        });
      }
    };

    document.addEventListener("click", handleClick, true);
    return () => {
      document.removeEventListener("click", handleClick, true);
    };
  }, []);

  return null;
}
