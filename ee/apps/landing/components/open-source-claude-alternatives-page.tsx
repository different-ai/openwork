import type { CompareSource } from "../lib/compare";
import {
  appsHeading,
  appsIntro,
  checkedDate,
  claudeAppAlternatives,
  claudeForOpenSourceNote,
  isClaudeOpenSource,
  modelsHeading,
  modelsIntro,
  modelsTable,
  openSourceClaudeAnswer,
  openSourceClaudeCheckedAt,
  openSourceClaudeFaq,
  openSourceClaudeHeading,
  openWeightModels,
  relatedLinks,
  runSections
} from "../lib/open-source-claude-alternatives";
import { DownloadLink } from "./download-link";
import { DownloadLinkEmailForm } from "./download-link-email-form";
import { SectionBody } from "./guide-page";
import { LandingFaq } from "./landing-faq";
import { CompareHero, CompareSection } from "./lp-compare";
import { LpCta } from "./lp-cta";
import { LpArrowLink } from "./lp-primitives";
import { SiteFooter } from "./site-footer";
import { SiteNav } from "./site-nav";

type Props = {
  stars: string;
  emailDownloadLink: boolean;
};

const jumpLinks = [
  { label: "Models", href: "#models-heading" },
  { label: "Apps", href: "#apps-heading" },
  { label: "Run one locally", href: "#run-locally" },
  { label: "Use your own key", href: "#own-keys" },
  { label: "FAQ", href: "#faq" }
];

function Sources({ sources }: { sources: CompareSource[] }) {
  return (
    <p className="flex flex-wrap gap-x-3 gap-y-1 text-[13px] leading-[20px] text-[var(--lp-muted)]">
      <span>Sources:</span>
      {sources.map((source) => (
        <a
          key={source.href}
          href={source.href}
          className="underline decoration-[var(--lp-border)] underline-offset-4 hover:decoration-[var(--lp-ink)]"
          {...(source.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}
        >
          {source.label}
        </a>
      ))}
    </p>
  );
}

function ModelsAtAGlance() {
  const table = modelsTable.table;
  if (!table) return null;
  const cell = "border-b border-[var(--lp-border)] py-3 pr-4 align-top md:pr-6";
  const makerColumn = 1;
  return (
    <table className="w-full border-collapse text-left text-[14.5px] leading-[22px] text-[var(--lp-body)]">
      <caption className="sr-only">{table.caption}</caption>
      <thead>
        <tr>
          {table.columns.map((column, index) => (
            <th
              key={column}
              scope="col"
              className={`${cell} font-medium text-[var(--lp-ink)] ${index === makerColumn ? "hidden sm:table-cell" : ""}`}
            >
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row, rowIndex) => (
          <tr key={row[0]}>
            <th scope="row" className={`${cell} font-medium text-[var(--lp-ink)]`}>
              <a href={`#${openWeightModels[rowIndex].id}`} className="hover:underline hover:underline-offset-4">
                {row[0]}
              </a>
            </th>
            {row.slice(1).map((value, index) => (
              <td key={`${row[0]}-${index}`} className={`${cell} ${index + 1 === makerColumn ? "hidden sm:table-cell" : ""}`}>
                {value}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Note({ text, link }: { text: string; link: { label: string; href: string } }) {
  const external = link.href.startsWith("http");
  return (
    <p className="text-[15px] leading-[24px] text-[var(--lp-body)]">
      {text}{" "}
      <a
        href={link.href}
        className="font-medium text-[var(--lp-ink)] underline decoration-[var(--lp-border)] underline-offset-4 hover:decoration-[var(--lp-ink)]"
        {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
      >
        {link.label}
      </a>
    </p>
  );
}

export function OpenSourceClaudeAlternativesPage({ stars, emailDownloadLink }: Props) {
  const download = <DownloadLink className="lp-pill-primary">Download OpenWork free</DownloadLink>;

  return (
    <div className="min-h-screen overflow-x-hidden bg-[var(--lp-page)] text-[var(--lp-ink)]">
      <SiteNav stars={stars} />

      <main className="mx-auto w-full max-w-[1040px] px-6 pb-8">
        <CompareHero
          heading={openSourceClaudeHeading}
          sub={openSourceClaudeAnswer}
          note={
            <>
              Checked <time dateTime={openSourceClaudeCheckedAt}>{checkedDate()}</time>. Every fact about another product
              links to its source.
            </>
          }
        >
          {emailDownloadLink ? <DownloadLinkEmailForm align="center" fallback={download} /> : download}
        </CompareHero>

        <nav aria-label="On this page" className="flex flex-wrap justify-center gap-x-6 gap-y-2 pb-6 text-[14px]">
          {jumpLinks.map((link) => (
            <a key={link.href} href={link.href} className="text-[var(--lp-body)] transition-colors hover:text-[var(--lp-ink)]">
              {link.label}
            </a>
          ))}
        </nav>

        <div className="mx-auto flex max-w-[760px] flex-col gap-3 border-y border-[var(--lp-border)] py-6">
          <Note {...isClaudeOpenSource} />
          <Note {...claudeForOpenSourceNote} />
        </div>

        <CompareSection id="models-heading" heading={modelsHeading}>
          <p className="-mt-4 mb-8 max-w-[720px] text-[16px] leading-[26px] text-[var(--lp-body)]">{modelsIntro}</p>
          <ModelsAtAGlance />
          <ul className="mt-10 divide-y divide-[var(--lp-border)] border-y border-[var(--lp-border)]">
            {openWeightModels.map((model) => (
              <li key={model.id} id={model.id} className="grid scroll-mt-28 gap-3 py-7 md:grid-cols-[220px_1fr] md:gap-8">
                <div>
                  <h3 className="text-[17px] font-medium leading-[24px] tracking-[-0.01em]">{model.family}</h3>
                  <p className="mt-1 text-[13px] text-[var(--lp-muted)]">{model.maker}</p>
                </div>
                <div className="flex min-w-0 flex-col gap-3 text-[15px] leading-[24px] text-[var(--lp-body)]">
                  <p className="text-[var(--lp-ink)]">{model.models}</p>
                  <p>{model.goodAt}</p>
                  <p>
                    <span className="font-medium text-[var(--lp-ink)]">Licence: </span>
                    {model.licence}
                    {model.licenceNote ? <span className="block mt-1">{model.licenceNote}</span> : null}
                  </p>
                  <div>
                    <pre className="overflow-x-auto rounded-[14px] bg-[var(--lp-tonal)] px-4 py-3 text-[13px] leading-[21px] text-[var(--lp-ink)]">
                      <code>{model.ollama.command}</code>
                    </pre>
                    <p className="mt-2 text-[14px] leading-[22px]">{model.ollama.note}</p>
                  </div>
                  <Sources sources={model.sources} />
                </div>
              </li>
            ))}
          </ul>
        </CompareSection>

        <CompareSection id="apps-heading" heading={appsHeading}>
          <p className="-mt-4 mb-8 max-w-[720px] text-[16px] leading-[26px] text-[var(--lp-body)]">{appsIntro}</p>
          <ul className="divide-y divide-[var(--lp-border)] border-y border-[var(--lp-border)]">
            {claudeAppAlternatives.map((app) => (
              <li key={app.name} className="grid gap-3 py-7 md:grid-cols-[220px_1fr] md:gap-8">
                <div>
                  <h3 className="text-[17px] font-medium leading-[24px] tracking-[-0.01em]">{app.name}</h3>
                  <p className="mt-1 text-[13px] text-[var(--lp-muted)]">{app.status}</p>
                </div>
                <div className="flex min-w-0 flex-col gap-3 text-[15px] leading-[24px] text-[var(--lp-body)]">
                  <p className="text-[var(--lp-ink)]">{app.kind}</p>
                  <p>{app.summary}</p>
                  <p>
                    <span className="font-medium text-[var(--lp-ink)]">Licence: </span>
                    {app.licence}
                  </p>
                  <p className="text-[var(--lp-ink)]">Pick it if: {app.fit}</p>
                  <Sources sources={app.sources} />
                </div>
              </li>
            ))}
          </ul>
        </CompareSection>

        {runSections.map((section) => (
          <CompareSection key={section.id} id={section.id} heading={section.heading}>
            <SectionBody section={section} />
          </CompareSection>
        ))}

        <div id="faq" className="scroll-mt-28 py-12 md:py-16">
          <LandingFaq entries={openSourceClaudeFaq} />
        </div>

        <LpCta
          heading="Run an open model on your own files."
          sub="OpenWork is free, open source, and works with Ollama, your own keys, or Claude."
          primary={{ label: "Download OpenWork free", href: "/download" }}
          secondary={{ label: "Compare with Claude Cowork", href: "/alternatives/claude-cowork" }}
          trust="macOS, Windows, and Linux."
        />

        <section aria-labelledby="related-heading" className="py-12 md:py-16">
          <h2 id="related-heading" className="mb-6 text-[24px] font-light tracking-[-0.01em]">
            Related
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {relatedLinks.map((link) => (
              <li key={link.href}>
                <LpArrowLink href={link.href}>{link.label}</LpArrowLink>
              </li>
            ))}
          </ul>
        </section>

        <div className="mt-8">
          <SiteFooter />
        </div>
      </main>
    </div>
  );
}
