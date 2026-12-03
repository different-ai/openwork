import { OpenSourceClaudeAlternativesPage } from "../../../components/open-source-claude-alternatives-page";
import { StructuredData } from "../../../components/structured-data";
import { downloadLinkEmailEnabled } from "../../../lib/download-link-email";
import { getGithubData } from "../../../lib/github";
import {
  OPEN_SOURCE_CLAUDE_PATH,
  OPEN_SOURCE_CLAUDE_URL,
  claudeAppAlternatives,
  openSourceClaudeAnswer,
  openSourceClaudeCheckedAt,
  openSourceClaudeFaq,
  openSourceClaudeHeading,
  openWeightModels
} from "../../../lib/open-source-claude-alternatives";
import { baseOpenGraph, withSocialMetadata } from "../../../lib/seo";

export const metadata = withSocialMetadata({
  title: "Open-source Claude alternatives: models, apps, and how to run them",
  description:
    "Open-weight models you can run instead of Claude, with their licences, open-source apps that replace the Claude app, and how to run one locally with Ollama or with your own keys.",
  alternates: {
    canonical: OPEN_SOURCE_CLAUDE_PATH
  },
  openGraph: {
    ...baseOpenGraph,
    url: OPEN_SOURCE_CLAUDE_URL
  }
});

const articleSchema = {
  "@context": "https://schema.org",
  "@type": "Article",
  headline: openSourceClaudeHeading,
  description: openSourceClaudeAnswer,
  url: OPEN_SOURCE_CLAUDE_URL,
  dateModified: openSourceClaudeCheckedAt,
  publisher: {
    "@type": "Organization",
    name: "OpenWork",
    url: "https://openworklabs.com"
  },
  about: [
    ...openWeightModels.map((model) => ({ "@type": "Thing", name: model.family })),
    ...claudeAppAlternatives.map((app) => ({ "@type": "SoftwareApplication", name: app.name }))
  ]
};

const faqSchema = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: openSourceClaudeFaq.map((entry) => ({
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
    { "@type": "ListItem", position: 2, name: openSourceClaudeHeading, item: OPEN_SOURCE_CLAUDE_URL }
  ]
};

export default async function OpenSourceClaudeAlternatives() {
  const [github, emailDownloadLink] = await Promise.all([getGithubData(), downloadLinkEmailEnabled()]);

  return (
    <>
      <StructuredData data={articleSchema} />
      <StructuredData data={faqSchema} />
      <StructuredData data={breadcrumbSchema} />
      <OpenSourceClaudeAlternativesPage stars={github.stars} emailDownloadLink={emailDownloadLink} />
    </>
  );
}
