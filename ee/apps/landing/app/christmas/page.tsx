import { ChristmasRolloutForm } from "../../components/christmas-rollout-form";
import { CompareHero, CompareSection } from "../../components/lp-compare";
import { SiteFooter } from "../../components/site-footer";
import { SiteNav } from "../../components/site-nav";
import { CHRISTMAS_REQUIREMENTS } from "../../lib/christmas-rollout";
import { getGithubData } from "../../lib/github";
import { baseOpenGraph, withSocialMetadata } from "../../lib/seo";

export const metadata = withSocialMetadata({
  title: "OpenWork: Christmas Self-Hosted Rollout",
  description:
    "We are taking on 3-5 teams over two weeks this Christmas to deploy and integrate OpenWork directly inside your own infrastructure, followed by a free 60-day trial.",
  alternates: {
    canonical: "/christmas",
  },
  openGraph: {
    ...baseOpenGraph,
    url: "https://openworklabs.com/christmas",
  },
});

export default async function ChristmasPage() {
  const github = await getGithubData();

  return (
    <div className="min-h-screen overflow-x-hidden bg-[var(--lp-page)] text-[var(--lp-ink)]">
      <SiteNav stars={github.stars} />

      <main id="main-content" className="mx-auto w-full max-w-[1040px] px-6 pb-8">
        <CompareHero
          heading="Self-hosted OpenWork on your premises this Christmas."
          sub="We build the open-source, on-premises alternative to the Anthropic Work Stack (Cowork, Dispatch, Duet). We normally only do hands-on self-hosted deployments for paid enterprise contracts. This Christmas we are taking on 3-5 teams for two weeks of hands-on integration, followed by a free 60-day trial."
        >
          <a
            href="#apply"
            className="doc-button inline-flex min-h-11 items-center justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lp-ink)]"
          >
            Apply in 2 minutes
          </a>
        </CompareHero>

        <CompareSection id="requirements-heading" heading="What we need from your side">
          <ul className="grid gap-3 sm:grid-cols-2">
            {CHRISTMAS_REQUIREMENTS.map((item) => (
              <li
                key={item.title}
                className="flex flex-col rounded-[20px] bg-[var(--lp-tonal)] p-6"
              >
                <h3 className="text-[17px] font-medium leading-[24px] tracking-[-0.01em]">
                  {item.title}
                </h3>
                <p className="mt-3 text-[15px] leading-[24px] text-[var(--lp-body)]">
                  {item.body}
                </p>
              </li>
            ))}
          </ul>
        </CompareSection>

        <div className="mt-10">
          <ChristmasRolloutForm />
        </div>

        <div className="mt-16">
          <SiteFooter />
        </div>
      </main>
    </div>
  );
}
