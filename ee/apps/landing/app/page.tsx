import { LandingHome } from "../components/landing-home";
import { getGithubData } from "../lib/github";
import { isPhoneUserAgent } from "../lib/download-link-email";
import { supportsPhoneOnboarding } from "../lib/phone-onboarding";
import { headers } from "next/headers";
import { StructuredData } from "../components/structured-data";
import { faqSchema, homeFaq } from "../lib/faq";
import { homeMetadata, withSocialMetadata } from "../lib/seo";

export const metadata = withSocialMetadata({
  ...homeMetadata,
  alternates: { canonical: "/" },
  openGraph: { url: "https://openworklabs.com" }
});

const softwareApplicationSchema = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "OpenWork",
  description: homeFaq[0].answer,
  url: "https://openworklabs.com",
  applicationCategory: "BusinessApplication",
  operatingSystem: "macOS, Windows, Linux",
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
    url: "https://openworklabs.com/pricing"
  },
  publisher: {
    "@type": "Organization",
    name: "OpenWork",
    url: "https://openworklabs.com"
  }
};

export default async function Home() {
  const github = await getGithubData();
  const cal = process.env.NEXT_PUBLIC_CAL_URL || "/enterprise#book";
  const agent = (await headers()).get("user-agent") ?? "";

  return (
    <>
      <StructuredData data={softwareApplicationSchema} />
      <StructuredData data={faqSchema(homeFaq)} />
      <LandingHome
        stars={github.stars}
        downloadHref={github.downloads.macos}
        windowsDownloadHref={github.downloads.windows}
        linuxDownloadHref={github.downloads.linux}
        callHref={cal}
        isMobileVisitor={isPhoneUserAgent(agent)}
        phoneOnboardingEnabled={supportsPhoneOnboarding(agent)}
      />
    </>
  );
}
