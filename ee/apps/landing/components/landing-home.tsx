"use client";

import { ArrowRight } from "lucide-react";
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
  emailDownloadLink: boolean;
};

const CLOUD_SIGNUP_URL = "https://app.openworklabs.com";

export function LandingHome(props: Props) {
  const primaryHref = props.isMobileVisitor ? CLOUD_SIGNUP_URL : "/download";
  const primaryLabel = props.isMobileVisitor ? "Open in browser" : "Download OpenWork";
  const emailsLink = props.isMobileVisitor && props.emailDownloadLink;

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
              <p className="mb-5 text-[13px] leading-relaxed text-[var(--lp-muted)]">
                Sovereign AI for knowledge workers
              </p>
              <h1
                id="sovereign-hero-heading"
                className="text-[clamp(2.5rem,4.4vw,3.25rem)] font-medium leading-[1.08] tracking-[-0.045em]"
              >
                <span className="block">Your AI workspace.</span>{" "}
                <span className="block">Without vendor lock-in.</span>
              </h1>
              <p className="mt-6 max-w-xl text-[17px] leading-[1.6] text-[var(--lp-body)] lg:text-lg">
                The open-source{" "}
                <Link href="/alternatives/claude-cowork" className="underline decoration-[var(--lp-border)] underline-offset-4 hover:decoration-current">
                  Claude Cowork alternative
                </Link>
                , and an alternative to Codex. Run any model on any infrastructure.
              </p>

              {emailsLink ? <DownloadLinkEmailForm phone className="mt-8" /> : null}
              <div className={`${emailsLink ? "mt-5" : "mt-8"} flex flex-wrap items-center gap-3`}>
                {emailsLink ? null : props.isMobileVisitor ? (
                  <a
                    href={CLOUD_SIGNUP_URL}
                    className="doc-button inline-flex items-center gap-2"
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open in browser <ArrowRight size={18} aria-hidden="true" />
                  </a>
                ) : (
                  <HeroDownloadButton />
                )}
                <a href="/enterprise" className="lp-btn lp-btn--secondary">
                  Explore enterprise
                </a>
              </div>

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
              heading="Feature parity. Zero lock-in."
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
            <div className="mt-10">
              <LpParityTable />
            </div>
            <div className="mt-6">
              <LpArrowLink href="/alternatives/claude-cowork">Claude Cowork alternative: the full comparison</LpArrowLink>
            </div>
          </section>

          <div className="mt-[120px] [&_h2]:!text-[36px] [&_h2]:!leading-[42px]">
            <LandingFaq />
          </div>

          <div className="mt-[120px]">
            <LpCta
              heading="Give your whole team an agent."
              sub="Free on desktop. Central management in Cloud. Private instances for enterprise."
              primary={{ label: primaryLabel, href: primaryHref }}
              secondary={{ label: "Talk to sales", href: props.callHref }}
              trust="Free & open source · No account required to start"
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
