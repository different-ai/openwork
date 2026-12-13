"use client";

import Link from "next/link";

import { LandingFaq } from "./landing-faq";
import { LandingHeroPrompt } from "./landing-hero-prompt";
import { LpCta } from "./lp-cta";
import { LpHeroBackground } from "./lp-hero-background";
import { LpParityTable } from "./lp-parity-table";
import { LpProductsShowcase } from "./lp-products-showcase";
import { LpArrowLink, LpSectionHeader } from "./lp-primitives";
import { SiteFooter } from "./site-footer";
import { SiteNav } from "./site-nav";
import { LpTrustRow } from "./lp-trust-row";
import { HeroDownloadButton } from "./hero-download-button";
import { DownloadLinkEmailForm } from "./download-link-email-form";

type Props = {
  stars: string;
  downloadHref: string;
  windowsDownloadHref: string;
  linuxDownloadHref: string;
  callHref: string;
  isMobileVisitor: boolean;
};

const CLOUD_SIGNUP_URL = "https://app.openworklabs.com";

export function LandingHome(props: Props) {
  const secondaryHref = props.isMobileVisitor ? CLOUD_SIGNUP_URL : "/download";
  const secondaryLabel = props.isMobileVisitor ? "Open in browser" : "Download OpenWork";

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-[var(--lp-page)] text-[var(--lp-ink)]">
      <LpHeroBackground />

      <div className="relative z-10">
        <SiteNav
          stars={props.stars}
          callUrl={props.callHref}
          mobilePrimaryHref={CLOUD_SIGNUP_URL}
          mobilePrimaryLabel="Open in browser"
          active="home"
        />

        <div
          aria-hidden="true"
          className="font-pixel mx-auto flex w-full max-w-[1176px] items-baseline justify-between px-6 pb-10 pt-6 text-[clamp(3rem,calc(21vw_-_11px),13.5rem)] leading-none tracking-[-0.06em] sm:pb-12 sm:pt-8 lg:pb-16"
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
            className="grid items-start gap-10 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,0.9fr)] lg:gap-12"
          >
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
              <div className="mt-7 flex flex-wrap items-center gap-3">
                <a href={props.callHref} className="lp-btn">Book a demo</a>
                {props.isMobileVisitor ? null : <HeroDownloadButton />}
              </div>
              <p className="mt-4 text-sm text-[var(--lp-body)]">
                Built for enterprise. Free for teams of up to 5.
              </p>
              {props.isMobileVisitor ? <DownloadLinkEmailForm phone className="mt-5" /> : null}

              <div className="mt-4 flex flex-wrap items-center gap-x-1.5 gap-y-2 text-xs text-[var(--lp-muted)]">
                <span>Free desktop app</span>
                <span aria-hidden="true">·</span>
                <Link href="/download" className="underline-offset-4 hover:underline">macOS</Link>
                <span aria-hidden="true">·</span>
                <a href={props.windowsDownloadHref} className="underline-offset-4 hover:underline">Windows</a>
                <span aria-hidden="true">·</span>
                <a href={props.linuxDownloadHref} className="underline-offset-4 hover:underline">Linux</a>
              </div>

              <LpTrustRow />
              </div>
            </div>
            {props.isMobileVisitor ? null : (
              <div className="flex min-w-0 self-stretch lg:items-end lg:justify-end">
                <LandingHeroPrompt className="w-full lg:max-w-[440px]" />
              </div>
            )}
          </section>

          <LpProductsShowcase />

          <section className="mt-20 lg:mt-[120px]" id="comparison">
            <LpSectionHeader
              label="OpenWork vs Claude Cowork"
              heading="Change models. Not the way your company works."
              right={
                <a href="/docs/start-here/migrate-from-claude-cowork" className="lp-pill-secondary lp-pill-sm !hidden md:!inline-flex">
                  See the migration guide
                </a>
              }
            />
            <a
              href="/docs/start-here/migrate-from-claude-cowork"
              className="lp-pill-secondary lp-pill-sm mt-6 md:!hidden"
            >
              See the migration guide
            </a>
            <p className="mt-5 max-w-2xl text-[17px] leading-relaxed text-[var(--lp-body)]">
              Keep your skills and connectors in one workspace. Try the same weekly update with Claude, GPT or Gemini, then choose the model that works best for your team.
            </p>
            <div className="mt-10">
              <LpParityTable />
            </div>
            <div className="mt-6 flex flex-wrap gap-x-6 gap-y-3">
              <LpArrowLink href="/alternatives/claude-cowork">Compare Claude Cowork alternatives</LpArrowLink>
              <LpArrowLink href="/alternatives/claude-cowork#competitor-monitoring">Try weekly competitor monitoring</LpArrowLink>
            </div>
          </section>

          <div className="mt-20 lg:mt-[120px]">
            <LpCta
              heading="Your best employees are doing shadow AI."
              sub="Give them an approved way to work with AI. See how to use company sign-in, choose which models each team can access and set spending limits."
              primary={{ label: "Book a security walkthrough", href: props.callHref }}
              secondary={{ label: "Explore enterprise", href: "/enterprise" }}
              trust="OpenWork Cloud or your infrastructure"
            />
          </div>

          <div className="mt-[120px] [&_h2]:!text-[36px] [&_h2]:!leading-[42px]">
            <LandingFaq />
          </div>

          <div className="mt-[120px]">
            <LpCta
              heading="Free for five. Built for thousands."
              sub="Start with a weekly update from your notes. Share the workflow with your team, then roll it out with IT."
              primary={{ label: "Book a demo", href: props.callHref }}
              secondary={{ label: secondaryLabel, href: secondaryHref }}
              trust="Free desktop app · No OpenWork account required"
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
