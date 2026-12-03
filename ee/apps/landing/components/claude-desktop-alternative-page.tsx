import { CLAUDE_COWORK_ALTERNATIVE_PATH, MIGRATION_GUIDE_PATH } from "../lib/claude-cowork-alternative";
import {
  claudeDesktopAlternativeAnswer,
  claudeDesktopAlternativeFaq,
  claudeDesktopAlternativeHeading,
  claudeDesktopRows,
  desktopSwitchCards
} from "../lib/claude-desktop-alternative";
import { DownloadLink } from "./download-link";
import { DownloadLinkEmailForm } from "./download-link-email-form";
import { LandingFaq } from "./landing-faq";
import { CompareCards, CompareHero, CompareSection } from "./lp-compare";
import { LpCta } from "./lp-cta";
import { LpArrowLink } from "./lp-primitives";
import { SiteFooter } from "./site-footer";
import { SiteNav } from "./site-nav";

type Props = {
  stars: string;
  emailDownloadLink: boolean;
};

export function ClaudeDesktopAlternativePage({ stars, emailDownloadLink }: Props) {
  const download = <DownloadLink className="lp-pill-primary">Download OpenWork free</DownloadLink>;

  return (
    <div className="min-h-screen overflow-x-hidden bg-[var(--lp-page)] text-[var(--lp-ink)]">
      <SiteNav stars={stars} />

      <main className="mx-auto w-full max-w-[1040px] px-6 pb-8">
        <CompareHero
          heading={claudeDesktopAlternativeHeading}
          sub={claudeDesktopAlternativeAnswer}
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

        <CompareSection id="compare-heading" heading="OpenWork vs Claude Desktop">
          <div className="overflow-x-auto rounded-[20px] border border-[var(--lp-border)] bg-white">
            <table className="w-full min-w-[600px] border-collapse text-left text-[15px] leading-[22px]">
              <caption className="sr-only">OpenWork and Claude Desktop compared across platforms, models, agent work, MCP, and accounts</caption>
              <thead>
                <tr className="border-b border-[var(--lp-border)] text-[13px] font-medium text-[var(--lp-muted)]">
                  <th scope="col" className="w-[26%] px-5 py-4">Capability</th>
                  <th scope="col" className="w-[37%] px-5 py-4">Claude Desktop</th>
                  <th scope="col" className="w-[37%] bg-[var(--lp-tonal)] px-5 py-4 text-[var(--lp-ink)]">OpenWork</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--lp-border)]">
                {claudeDesktopRows.map((row) => (
                  <tr key={row.capability}>
                    <th scope="row" className="px-5 py-4 align-top font-medium text-[var(--lp-ink)]">
                      {row.capability}
                    </th>
                    <td className="px-5 py-4 align-top text-[var(--lp-body)]">
                      {row.claudeDesktop}
                      <a
                        href={row.claudeDesktopSource.href}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-1 block text-[13px] text-[var(--lp-muted)] underline underline-offset-4"
                      >
                        Source: {row.claudeDesktopSource.label}
                      </a>
                    </td>
                    <td className="bg-[var(--lp-tonal)] px-5 py-4 align-top text-[var(--lp-ink)]">{row.openwork}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 text-[13px] text-[var(--lp-muted)]">
            Claude Desktop details come from Anthropic&apos;s public documentation, linked in each row.
          </p>
          <div className="mt-6 flex flex-col gap-3">
            <LpArrowLink href={CLAUDE_COWORK_ALTERNATIVE_PATH}>
              Looking specifically at Cowork? See the 25-capability Claude Cowork comparison
            </LpArrowLink>
            <LpArrowLink href="/guides/claude-artifacts-alternative">
              Compare OpenWork artifacts with Claude Artifacts
            </LpArrowLink>
          </div>
        </CompareSection>

        <CompareSection id="why-heading" heading="Why people switch">
          <CompareCards cards={desktopSwitchCards} />
        </CompareSection>

        <div className="py-12 md:py-16">
          <LandingFaq entries={claudeDesktopAlternativeFaq} />
        </div>

        <LpCta
          heading="Keep your workflow. Choose your models."
          sub="Import your Claude chats, skills, and MCP servers in minutes."
          primary={{ label: "Download OpenWork free", href: "/download" }}
          secondary={{ label: "Migration guide", href: MIGRATION_GUIDE_PATH }}
          trust="Open source (MIT) · macOS, Windows, and Linux."
        />

        <div className="mt-16">
          <SiteFooter />
        </div>
      </main>
    </div>
  );
}
