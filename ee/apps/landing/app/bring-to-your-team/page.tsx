import { CompareHero, CompareSection } from "../../components/lp-compare";
import { LpCopyButton } from "../../components/lp-copy";
import { LpCta } from "../../components/lp-cta";
import { LpArrowLink } from "../../components/lp-primitives";
import { SiteFooter } from "../../components/site-footer";
import { SiteNav } from "../../components/site-nav";
import { BRING_TO_YOUR_TEAM_PATH, BRING_TO_YOUR_TEAM_URL, teamAnswers, teamMessage } from "../../lib/bring-to-your-team";
import { getGithubData } from "../../lib/github";
import { withSocialMetadata } from "../../lib/seo";

export const metadata = withSocialMetadata({
  title: "Bring OpenWork to your team",
  description:
    "Using OpenWork on your own? Copy a short message for your manager, with the answers security and IT ask for: SOC 2 Type II, your own model keys, free for teams of up to 5.",
  alternates: { canonical: BRING_TO_YOUR_TEAM_PATH },
  openGraph: { url: BRING_TO_YOUR_TEAM_URL }
});

export default async function BringToYourTeam() {
  const github = await getGithubData();

  return (
    <div className="min-h-screen overflow-x-hidden bg-[var(--lp-page)] text-[var(--lp-ink)]">
      <SiteNav stars={github.stars} />

      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-6 pb-8">
        <CompareHero
          heading="Bring OpenWork to your team."
          sub="You already use it. Send your manager a short note, with the answers security and IT will ask for."
        >
          <LpCopyButton value={teamMessage} label="Copy the message" size="md" />
        </CompareHero>

        <section id="message" aria-labelledby="message-heading" className="mx-auto max-w-[760px] scroll-mt-28">
          <div className="rounded-[24px] bg-[var(--lp-tonal)] p-6 md:p-8">
            <h2 id="message-heading" className="text-[17px] font-medium leading-[24px] tracking-[-0.01em]">
              Message for your manager
            </h2>
            <p className="mt-5 whitespace-pre-line rounded-[14px] bg-white p-5 text-[15px] leading-[24px] text-[var(--lp-body)]">
              {teamMessage}
            </p>
          </div>
        </section>

        <CompareSection id="answers-heading" heading="What they will ask">
          <ul className="grid gap-3 sm:grid-cols-2">
            {teamAnswers.map((item) => (
              <li key={item.question} className="flex flex-col rounded-[20px] bg-[var(--lp-tonal)] p-6">
                <h3 className="text-[17px] font-medium leading-[24px] tracking-[-0.01em]">{item.question}</h3>
                <p className="mt-3 flex-1 text-[15px] leading-[24px] text-[var(--lp-body)]">{item.answer}</p>
                <div className="mt-5">
                  <LpArrowLink href={item.link.href} external={item.link.external}>{item.link.label}</LpArrowLink>
                </div>
              </li>
            ))}
          </ul>
        </CompareSection>

        <LpCta
          heading="Your manager wants to talk to someone?"
          sub="We walk IT and security through sign-in, model access and deployment."
          primary={{ label: "Book a call", href: "/enterprise#book" }}
          secondary={{ label: "See enterprise", href: "/enterprise" }}
          trust="Free for teams of up to 5."
        />

        <div className="mt-16">
          <SiteFooter />
        </div>
      </main>
    </div>
  );
}
