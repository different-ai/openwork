"use client";

import Link from "next/link";

import { HomeFold } from "./home-fold";
import { LandingFaq } from "./landing-faq";
import { LpCta } from "./lp-cta";
import styles from "./landing-home.module.css";
import { LpHomeWorkflow } from "./lp-home-workflow";
import { LpParityTable } from "./lp-parity-table";
import { LpProductsShowcase } from "./lp-products-showcase";
import { Plus } from "lucide-react";
import { LpArrowLink } from "./lp-primitives";
import { SiteFooter } from "./site-footer";
import { SiteNav } from "./site-nav";
import { LpTrustRow } from "./lp-trust-row";
import { DownloadLink } from "./download-link";
import { DownloadLinkEmailForm } from "./download-link-email-form";
import { phoneOnboarding } from "../lib/phone-onboarding";

type Props = {
  stars: string;
  downloadHref: string;
  windowsDownloadHref: string;
  linuxDownloadHref: string;
  callHref: string;
  isMobileVisitor: boolean;
  phoneOnboardingEnabled: boolean;
};

function PhoneWelcome() {
  return (
    <div className="mt-7 flex max-w-[420px] flex-col">
      <a href={phoneOnboarding.href} className="lp-btn min-h-12 justify-center">{phoneOnboarding.label}</a>
      <details className="mt-2">
        <summary className="cursor-pointer py-3 text-center text-sm text-[var(--lp-body)]">Get the desktop app</summary>
        <DownloadLinkEmailForm phone showBrowserLink={false} />
      </details>
    </div>
  );
}

export function LandingHome(props: Props) {
  return (
    <div className="relative min-h-screen overflow-x-hidden bg-[var(--lp-page)] text-[var(--lp-ink)]">
      <div className="relative z-10">
        <SiteNav
          stars={props.stars}
          callUrl={props.callHref}
          mobilePrimaryHref={props.phoneOnboardingEnabled ? phoneOnboarding.href : "https://app.openworklabs.com"}
          mobilePrimaryLabel={props.phoneOnboardingEnabled ? phoneOnboarding.label : "Open in browser"}
          active="home"
        />

        <div
          aria-hidden="true"
          className="font-pixel mx-auto flex w-full max-w-[1176px] items-baseline justify-between px-6 pb-6 pt-3 text-[clamp(3rem,calc(21vw_-_11px),13.5rem)] leading-none tracking-[-0.06em] sm:pb-12 sm:pt-8 lg:pb-16"
        >
          {Array.from("Open").map((letter, index) => (
            <span key={`open-${index}`}>{letter}</span>
          ))}
          {Array.from("Work").map((letter, index) => (
            <span key={`work-${index}`} className="lp-wordmark-sans">
              {letter}
            </span>
          ))}
        </div>

        <main className="mx-auto w-full max-w-[1176px] px-6 pb-8">
          <section
            aria-labelledby="sovereign-hero-heading"
            className={`${styles.hero} grid items-start gap-10 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,0.9fr)] lg:gap-12`}
          >
            <HomeFold phone={props.isMobileVisitor} />
            <div className="relative min-w-0 lg:pt-2">
              <div className="relative">
              <h1
                id="sovereign-hero-heading"
                className="text-[clamp(1.75rem,8.9vw,3.25rem)] font-medium leading-[1.08] tracking-[-0.045em] lg:text-[clamp(2.5rem,4.4vw,3.25rem)]"
              >
                <span className="block">Frontier Lab UX.</span>{" "}
                <span className="block">Without the lock-in.</span>
              </h1>
              <p className="mt-6 max-w-xl text-[17px] leading-[1.6] text-[var(--lp-body)] lg:text-lg">
                OpenWork is the open-source alternative to Claude Cowork and Anthropic’s wider work suite.{" "}
                Give every employee an AI agent that works with your models, your tools and your infrastructure.
              </p>
              {props.phoneOnboardingEnabled ? <PhoneWelcome /> : (
                <div className="mt-7 flex flex-wrap items-center gap-3">
                  {props.isMobileVisitor ? null : <DownloadLink className="lp-btn">Download OpenWork ↓</DownloadLink>}
                  <a href={props.callHref} className={props.isMobileVisitor ? "lp-btn" : "lp-btn lp-btn--secondary"}>Book a demo</a>
                </div>
              )}
              {props.isMobileVisitor ? !props.phoneOnboardingEnabled && <DownloadLinkEmailForm phone className="mt-5" /> : (
                <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-[var(--lp-muted)]">
                  <span>Free desktop app</span>
                  <span aria-hidden="true">·</span>
                  <Link href="/download" className="hover:underline">macOS</Link>
                  <a href={props.windowsDownloadHref} className="hover:underline">Windows</a>
                  <a href={props.linuxDownloadHref} className="hover:underline">Linux</a>
                </div>
              )}
              <LpTrustRow />
              </div>
            </div>
          </section>

          <LpProductsShowcase />
          <LpHomeWorkflow />

          <section className="mt-20 scroll-mt-28 border-y border-[var(--lp-border)] lg:mt-28" id="comparison" aria-label="Compare and learn more">
            <details id="compare-details" className="group">
              <summary className="flex cursor-pointer list-none focus-visible:outline-2 focus-visible:outline-offset-4 items-center justify-between gap-5 py-6 text-xl tracking-tight md:py-8 md:text-2xl [&::-webkit-details-marker]:hidden">
                How does OpenWork compare to Claude Cowork?
                <Plus aria-hidden="true" className="size-5 shrink-0 group-open:rotate-45" />
              </summary>
              <div className="pb-8">
                <LpParityTable />
                <div className="mt-6 flex flex-wrap gap-x-6 gap-y-3">
                  <LpArrowLink href="/alternatives/claude-cowork">Compare Claude Cowork alternatives</LpArrowLink>
                </div>
              </div>
            </details>
            <details id="faq-details" className="group border-t border-[var(--lp-border)]">
              <summary className="flex cursor-pointer list-none focus-visible:outline-2 focus-visible:outline-offset-4 items-center justify-between gap-5 py-6 text-xl tracking-tight md:py-8 md:text-2xl [&::-webkit-details-marker]:hidden">
                Frequently asked questions
                <Plus aria-hidden="true" className="size-5 shrink-0 group-open:rotate-45" />
              </summary>
              <div className="pb-6 [&_h2]:sr-only">
                <LandingFaq />
              </div>
            </details>
          </section>

          <div className="mt-20 lg:mt-24">
            <LpCta
              heading="Free for five. Built for thousands."
              sub="Give your team the same tools with company sign-in, spending limits and audit logs."
              primary={{ label: "Book a demo", href: props.callHref }}
              secondary={{ label: "Explore enterprise", href: "/enterprise" }}
              trust="OpenWork Cloud or your infrastructure"
            />
          </div>

          <div className="mt-16">
            <SiteFooter />
          </div>
        </main>
      </div>
    </div>
  );
}
