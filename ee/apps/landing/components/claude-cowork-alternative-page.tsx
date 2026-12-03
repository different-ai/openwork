import { CLAUDE_COWORK_3P_PATH } from "../lib/claude-cowork-3p";
import {
  MIGRATION_GUIDE_PATH,
  alternativeCards,
  claudeCoworkAlternativeAnswer,
  claudeCoworkAlternativeFaq,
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
  emailDownloadLink: boolean;
};

export function ClaudeCoworkAlternativePage({ stars, emailDownloadLink }: Props) {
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
              No account needed. Rolling out to a team?{" "}
              <a href="/enterprise" className="underline underline-offset-4">See enterprise</a>
            </>
          }
        >
          {emailDownloadLink ? (
            <DownloadLinkEmailForm align="center" fallback={download} />
          ) : download}
        </CompareHero>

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
                  <p className="mt-2 text-[15px] leading-[24px] text-[var(--lp-ink)]">Pick it if: {item.fit}</p>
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
