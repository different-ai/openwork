import Link from "next/link";
import { coworkWorkflows } from "../lib/cowork-workflows";

import { CLAUDE_COWORK_3P_PATH } from "../lib/claude-cowork-3p";
import {
  HOME_LINK_LABEL,
  MIGRATION_GUIDE_PATH,
  allAlternatives,
  alternativeCards,
  alternativeGroups,
  comparisonHeading,
  claudeCoworkAlternativeAnswer,
  claudeCoworkAlternativeFaq,
  monitoring,
  claudeCoworkAlternativeHeading,
  otherAlternatives,
  otherAlternativesHeading,
  otherAlternativesIntro,
  recentWork,
  recentWorkHeading,
  recentWorkIntro
} from "../lib/claude-cowork-alternative";
import { CoworkComparison } from "./cowork-comparison";
import { CoworkCostCalculator } from "./cowork-cost-calculator";
import { CoworkVideo } from "./cowork-video";
import { DownloadLink } from "./download-link";
import { DownloadLinkEmailForm } from "./download-link-email-form";
import { LandingFaq } from "./landing-faq";
import { CompareCards, CompareHero, CompareSection } from "./lp-compare";
import { LpCta } from "./lp-cta";
import { LpAlphaBadge, LpArrowLink } from "./lp-primitives";
import { SiteFooter } from "./site-footer";
import { SiteNav } from "./site-nav";

type Props = {
  stars: string;
};

export function ClaudeCoworkAlternativePage({ stars }: Props) {
  const download = <DownloadLink className="lp-pill-primary">Download OpenWork free</DownloadLink>;

  return (
    <div className="min-h-screen overflow-x-hidden bg-[var(--lp-page)] text-[var(--lp-ink)]">
      <SiteNav stars={stars} />

      <main className="mx-auto w-full max-w-[1040px] px-6 pb-8">
        <CompareHero
          heading={claudeCoworkAlternativeHeading}
          sub={claudeCoworkAlternativeAnswer}
          note={
            <>
              No OpenWork account needed. <a href="/desktop" className="underline underline-offset-4">Try the desktop preview</a> · <a href={MIGRATION_GUIDE_PATH} className="underline underline-offset-4">Move your plugins</a>
            </>
          }
        >
          <DownloadLinkEmailForm align="center" fallback={download} />
        </CompareHero>

        <section id="workflows" aria-labelledby="workflows-heading" className="scroll-mt-28 py-12 md:py-16">
          <h2 id="workflows-heading" className="text-4xl font-medium tracking-tight">Coming from Claude?</h2>
          <p className="mb-7 mt-4 max-w-2xl text-[17px] leading-relaxed text-[var(--lp-body)]">
            Start with your files in Desktop, or find a familiar Claude workflow below.
          </p>
          <ul className="divide-y divide-[var(--lp-border)] border-y border-[var(--lp-border)]">
            {coworkWorkflows.map(({ from, task, to, href }) => (
              <li key={from}>
                <a className="grid items-center gap-2 py-5 hover:bg-[var(--lp-tonal)] md:grid-cols-[1fr_2fr_1fr] md:gap-6" href={href}>
                  <span className="font-medium">{from}</span>
                  <span className="text-[15px] leading-6 text-[var(--lp-body)]">{task}</span>
                  <span className="text-sm font-medium md:text-right">{to} →</span>
                </a>
              </li>
            ))}
          </ul>
        </section>

        <CompareSection id="alternatives-heading" heading={comparisonHeading}>
          <p className="-mt-4 mb-8 max-w-[680px] text-[16px] leading-[26px] text-[var(--lp-body)]">
            Grouped by what you pay and whether the code is open. We make{" "}
            <Link href="/" className="underline underline-offset-4">{HOME_LINK_LABEL}</Link>; the other seven are described from
            each product&apos;s own pages, linked in the last column.
          </p>
          <div className="overflow-x-auto rounded-[20px] border border-[var(--lp-border)] bg-white">
            <table className="w-full min-w-[760px] border-collapse text-left text-[15px] leading-[22px]">
              <caption className="sr-only">Claude Cowork alternatives grouped by cost and license</caption>
              <thead>
                <tr className="border-b border-[var(--lp-border)] text-[13px] font-medium text-[var(--lp-muted)]">
                  <th scope="col" className="w-[17%] px-5 py-4">Alternative</th>
                  <th scope="col" className="w-[13%] px-5 py-4">License</th>
                  <th scope="col" className="w-[25%] px-5 py-4">Cost</th>
                  <th scope="col" className="w-[28%] px-5 py-4">Pick it if</th>
                  <th scope="col" className="w-[17%] px-5 py-4">Source</th>
                </tr>
              </thead>
              {alternativeGroups.map((group) => (
                <tbody key={group.kind} className="divide-y divide-[var(--lp-border)] border-b border-[var(--lp-border)] last:border-b-0">
                  <tr className="bg-[var(--lp-tonal)]">
                    <th scope="colgroup" colSpan={5} className="px-5 py-3 text-[13px] font-medium text-[var(--lp-ink)]">
                      {group.heading}
                    </th>
                  </tr>
                  {allAlternatives
                    .filter((item) => item.kind === group.kind)
                    .map((item) => (
                      <tr key={item.name}>
                        <th scope="row" className="px-5 py-4 align-top font-medium text-[var(--lp-ink)]">{item.name}</th>
                        <td className="px-5 py-4 align-top text-[var(--lp-body)]">{item.license ?? "—"}</td>
                        <td className="px-5 py-4 align-top text-[var(--lp-body)]">{item.cost}</td>
                        <td className="px-5 py-4 align-top text-[var(--lp-body)]">{item.fit}</td>
                        <td className="px-5 py-4 align-top">
                          <a
                            href={item.source.href}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[13px] text-[var(--lp-muted)] underline underline-offset-4"
                          >
                            {item.source.label}
                          </a>
                        </td>
                      </tr>
                    ))}
                </tbody>
              ))}
            </table>
          </div>
        </CompareSection>

        <CoworkVideo />

        <CoworkComparison />

        <div id="cost" className="scroll-mt-28 py-12 md:py-16">
          <CoworkCostCalculator />
          <div className="mt-6 flex flex-col gap-3">
            <LpArrowLink href="/guides/claude-cowork-pricing">What each Claude plan with Cowork costs and includes</LpArrowLink>
            <LpArrowLink href="/guides/reduce-llm-costs">How to spend less on the same work, benchmarked</LpArrowLink>
            <LpArrowLink href={CLAUDE_COWORK_3P_PATH}>On Bedrock, Vertex, or Foundry? Compare features with Claude on 3P</LpArrowLink>
            <LpArrowLink href="/alternatives/claude-desktop">Comparing with Claude Desktop in general? See OpenWork vs Claude Desktop</LpArrowLink>
          </div>
        </div>

        <CompareSection id="competitor-monitoring" heading={monitoring.heading}>
          <div className="max-w-[740px] space-y-5 text-[16px] leading-[26px] text-[var(--lp-body)]">
            <p>{monitoring.answer}</p>
            <ol className="list-decimal space-y-3 pl-5">
              {monitoring.steps.map((step) => <li key={step}>{step}</li>)}
            </ol>
            <blockquote className="rounded-[20px] bg-[var(--lp-tonal)] p-6 text-[var(--lp-ink)]">
              {monitoring.prompt}
            </blockquote>
            <LpArrowLink href="/guides/persistent-ai-agents">Schedule recurring work</LpArrowLink>
          </div>
        </CompareSection>

        <CompareSection id="why-heading" heading="Why people switch">
          <CompareCards cards={alternativeCards} />
        </CompareSection>

        <CompareSection id="recent-heading" heading={recentWorkHeading}>
          <p className="-mt-4 mb-8 max-w-[640px] text-[16px] leading-[26px] text-[var(--lp-body)]">{recentWorkIntro}</p>
          <ul className="grid gap-3 sm:grid-cols-2">
            {recentWork.map((item) => (
              <li key={item.title} className="flex flex-col rounded-[20px] bg-[var(--lp-tonal)] p-6">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[17px] font-medium leading-[24px] tracking-[-0.01em]">{item.title}</h3>
                  {item.preview ? <LpAlphaBadge>Preview</LpAlphaBadge> : null}
                </div>
                <p className="mt-3 flex-1 text-[15px] leading-[24px] text-[var(--lp-body)]">{item.detail}</p>
                {item.href ? (
                  <div className="mt-5">
                    <LpArrowLink href={item.href}>Read more</LpArrowLink>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </CompareSection>

        <CompareSection id="others-heading" heading={otherAlternativesHeading}>
          <p className="-mt-4 mb-8 max-w-[640px] text-[16px] leading-[26px] text-[var(--lp-body)]">{otherAlternativesIntro}</p>
          <ul className="divide-y divide-[var(--lp-border)] border-y border-[var(--lp-border)]">
            {otherAlternatives.map((item) => (
              <li key={item.name} className="grid gap-3 py-6 md:grid-cols-[220px_1fr] md:gap-8">
                <div>
                  <h3 className="text-[17px] font-medium leading-[24px] tracking-[-0.01em]">{item.name}</h3>
                  <p className="mt-1 text-[13px] text-[var(--lp-muted)]">{item.kind}</p>
                </div>
                <div>
                  <p className="text-[15px] leading-[24px] text-[var(--lp-body)]">{item.summary}</p>
                  <div className="mt-3">
                    <LpArrowLink href={item.source.href} external>
                      {item.source.label}
                    </LpArrowLink>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </CompareSection>

        <div className="py-12 md:py-16">
          <LandingFaq entries={claudeCoworkAlternativeFaq} />
        </div>

        <LpCta
          heading="Bring your Cowork setup with you."
          sub="Skills, plugins, and MCP servers carry over."
          primary={{ label: "Download OpenWork free", href: "/download" }}
          secondary={{ label: "Migration guide", href: MIGRATION_GUIDE_PATH }}
          trust="macOS, Windows, and Linux."
        />

        <div className="mt-16">
          <SiteFooter />
        </div>
      </main>
    </div>
  );
}
