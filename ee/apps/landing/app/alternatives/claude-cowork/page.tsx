import { ClaudeCoworkAlternativePage } from "../../../components/claude-cowork-alternative-page";
import { StructuredData } from "../../../components/structured-data";
import {
  CLAUDE_COWORK_ALTERNATIVE_URL,
  allAlternatives,
  claudeCoworkAlternativeDescription,
  claudeCoworkAlternativeFaq,
  claudeCoworkAlternativeTitle,
  openworkAlternative
} from "../../../lib/claude-cowork-alternative";
import { coworkVideoSchema } from "../../../lib/cowork-video";
import { downloadLinkEmailEnabled } from "../../../lib/download-link-email";
import { getGithubData } from "../../../lib/github";
import { baseOpenGraph, withSocialMetadata } from "../../../lib/seo";

export const metadata = withSocialMetadata({
  title: claudeCoworkAlternativeTitle,
  description: claudeCoworkAlternativeDescription,
  alternates: {
    canonical: "/alternatives/claude-cowork"
  },
  openGraph: {
    ...baseOpenGraph,
    url: "https://openworklabs.com/alternatives/claude-cowork"
  }
});

const softwareApplicationSchema = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "OpenWork",
  description:
    "Free, open-source alternative to Claude Cowork. Desktop app for macOS, Windows, and Linux that works with 50+ model providers and your own API keys.",
  url: CLAUDE_COWORK_ALTERNATIVE_URL,
  applicationCategory: "BusinessApplication",
  operatingSystem: "macOS, Windows, Linux",
  isAccessibleForFree: true,
  license: "https://github.com/different-ai/openwork/blob/dev/LICENSE",
  downloadUrl: "https://openworklabs.com/download",
  offers: {
    "@type": "Offer",
    price: "0",
    priceCurrency: "USD",
    url: "https://openworklabs.com/download"
  },
  publisher: {
    "@type": "Organization",
    name: "OpenWork",
    url: "https://openworklabs.com"
  }
};

const faqSchema = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: claudeCoworkAlternativeFaq.map((entry) => ({
    "@type": "Question",
    name: entry.question,
    acceptedAnswer: {
      "@type": "Answer",
      text: entry.answer
    }
  }))
};

const alternativesListSchema = {
  "@context": "https://schema.org",
  "@type": "ItemList",
  name: claudeCoworkAlternativeTitle,
  itemListElement: allAlternatives.map((item, index) => ({
    "@type": "ListItem",
    position: index + 1,
    name: item.name,
    url: item === openworkAlternative ? "https://openworklabs.com" : item.source.href
  }))
};

const breadcrumbSchema = {
  "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: [
    { "@type": "ListItem", position: 1, name: "OpenWork", item: "https://openworklabs.com" },
    {
      "@type": "ListItem",
      position: 2,
      name: "Claude Cowork alternatives",
      item: CLAUDE_COWORK_ALTERNATIVE_URL
    }
  ]
};

export default async function ClaudeCoworkAlternative() {
  const [github, emailDownloadLink] = await Promise.all([getGithubData(), downloadLinkEmailEnabled()]);

  return (
    <>
      <StructuredData data={softwareApplicationSchema} />
      <StructuredData data={faqSchema} />
      <StructuredData data={alternativesListSchema} />
      <StructuredData data={breadcrumbSchema} />
      <StructuredData data={coworkVideoSchema} />
      <ClaudeCoworkAlternativePage stars={github.stars} emailDownloadLink={emailDownloadLink} />
    </>
  );
}
