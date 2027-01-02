import { headers } from "next/headers";
import { phoneOnboarding, supportsPhoneOnboarding } from "../../lib/phone-onboarding";
import { PricingGrid } from "../../components/pricing-grid";
import { SiteFooter } from "../../components/site-footer";
import { SiteNav } from "../../components/site-nav";
import { StructuredData } from "../../components/structured-data";
import { getGithubData } from "../../lib/github";
import { baseOpenGraph, withSocialMetadata } from "../../lib/seo";

const pricingSchema = {
  "@context": "https://schema.org",
  "@type": "Product",
  name: "OpenWork",
  description:
    "OpenWork is an open source Claude Cowork alternative — a desktop app for teams to use 50+ LLMs, bring their own keys, and share reusable agent setups with guardrails.",
  brand: { "@type": "Brand", name: "OpenWork" },
  offers: [
    {
      "@type": "Offer",
      name: "Free",
      price: "0",
      priceCurrency: "USD",
      url: "https://app.openworklabs.com?mode=sign-up",
      availability: "https://schema.org/InStock",
      description:
        "Free plan on OpenWork Cloud, limited to 5 users. Open source desktop app with bring-your-own-keys; self-host the full platform free for organizations up to 5 users."
    },
    {
      "@type": "Offer",
      name: "Team",
      price: "10",
      priceCurrency: "USD",
      url: "https://app.openworklabs.com/dashboard/billing",
      availability: "https://schema.org/InStock",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: "10",
        priceCurrency: "USD",
        unitText: "user per month"
      },
      description:
        "$10 per user per month, unlimited users. SSO/SAML, Extension Marketplace, distributed keys, cloud automations, basic analytics, standard support included."
    },
    {
      "@type": "Offer",
      name: "Enterprise",
      price: "25",
      priceCurrency: "USD",
      url: "https://app.openworklabs.com/dashboard/billing?plan=enterprise",
      availability: "https://schema.org/InStock",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: "25",
        priceCurrency: "USD",
        unitText: "user per month"
      },
      description:
        "$25 per user per month by card. Everything in Team plus SCIM, desktop policies, usage analytics, audit log and white-labeling. Annual contracts available."
    }
  ]
};

export const metadata = withSocialMetadata({
  title: "OpenWork Pricing — Free for up to 5 users, Team $10 and Enterprise $25 per user",
  description:
    "OpenWork Cloud Free plan for up to 5 users; Team is $10 per user/month with SSO; self-hosting is free for organizations up to 5 users. Enterprise is $25 per user/month and adds SCIM, desktop policies and audit logs, by card or on an annual contract.",
  alternates: {
    canonical: "/pricing"
  },
  openGraph: {
    ...baseOpenGraph,
    url: "https://openworklabs.com/pricing"
  }
});

export default async function PricingPage() {
  const github = await getGithubData();
  const phone = supportsPhoneOnboarding((await headers()).get("user-agent") ?? "");
  const callUrl = process.env.NEXT_PUBLIC_CAL_URL || "/enterprise#book";

  return (
    <div className="relative min-h-screen overflow-hidden text-[#011627]">
      <StructuredData data={pricingSchema} />
      <div className="relative z-10 flex min-h-screen flex-col items-center pb-3 pt-1 md:pb-4 md:pt-2">
        <div className="w-full">
          <SiteNav
            stars={github.stars}
            callUrl={callUrl}
            active="pricing"
            mobilePrimaryHref={phone ? phoneOnboarding.href : undefined}
            mobilePrimaryLabel={phone ? phoneOnboarding.label : undefined}
          />
        </div>

        <main className="mx-auto flex w-full max-w-6xl flex-col gap-16 px-6 pb-24 md:gap-20 md:px-8 md:pb-28">
          <section className="max-w-4xl pt-6 md:pt-10">
            <h1 className="mb-6 text-4xl font-medium leading-[1.05] tracking-tight md:text-5xl lg:text-6xl">
              OpenWork pricing — free, team, and enterprise
            </h1>
          </section>

          <PricingGrid
            freeCta={phone ? phoneOnboarding : undefined}
            callUrl={callUrl}
            showHeader={false}
          />

          <SiteFooter />
        </main>
      </div>
    </div>
  );
}
