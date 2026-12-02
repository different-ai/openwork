import { ClaudeDesktopAlternativePage } from "../../../components/claude-desktop-alternative-page";
import { StructuredData } from "../../../components/structured-data";
import {
  CLAUDE_DESKTOP_ALTERNATIVE_PATH,
  CLAUDE_DESKTOP_ALTERNATIVE_URL,
  claudeDesktopAlternativeFaq
} from "../../../lib/claude-desktop-alternative";
import { downloadLinkEmailEnabled } from "../../../lib/download-link-email";
import { getGithubData } from "../../../lib/github";
import { baseOpenGraph, withSocialMetadata } from "../../../lib/seo";

export const metadata = withSocialMetadata({
  title: "Open-source Claude Desktop alternative: OpenWork",
  description:
    "OpenWork is the free, open-source alternative to Claude Desktop for macOS, Windows, and Linux. Use Claude, OpenAI, Gemini, or local Ollama models with your own keys and MCP servers.",
  alternates: {
    canonical: CLAUDE_DESKTOP_ALTERNATIVE_PATH
  },
  openGraph: {
    ...baseOpenGraph,
    url: CLAUDE_DESKTOP_ALTERNATIVE_URL
  }
});

const softwareApplicationSchema = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  name: "OpenWork",
  description:
    "Free, open-source alternative to Claude Desktop for macOS, Windows, and Linux. Works with 50+ model providers, Ollama local models, MCP servers, and interactive MCP Apps.",
  url: CLAUDE_DESKTOP_ALTERNATIVE_URL,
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
  mainEntity: claudeDesktopAlternativeFaq.map((entry) => ({
    "@type": "Question",
    name: entry.question,
    acceptedAnswer: {
      "@type": "Answer",
      text: entry.answer
    }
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
      name: "Claude Desktop alternative",
      item: CLAUDE_DESKTOP_ALTERNATIVE_URL
    }
  ]
};

export default async function ClaudeDesktopAlternative() {
  const [github, emailDownloadLink] = await Promise.all([getGithubData(), downloadLinkEmailEnabled()]);

  return (
    <>
      <StructuredData data={softwareApplicationSchema} />
      <StructuredData data={faqSchema} />
      <StructuredData data={breadcrumbSchema} />
      <ClaudeDesktopAlternativePage stars={github.stars} emailDownloadLink={emailDownloadLink} />
    </>
  );
}
