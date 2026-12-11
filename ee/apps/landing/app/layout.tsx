import "./globals.css";
import { Inter, JetBrains_Mono } from "next/font/google";
import Script from "next/script";
import { BotIdClient } from "botid/client";
import { WebMcpProvider } from "../components/webmcp-provider";
import { StructuredData } from "../components/structured-data";
import { POSTHOG_PROJECT_KEY } from "../lib/posthog-client";
import { getGithubData } from "../lib/github";
import { DownloadProvider } from "../components/download-link";
import { LandingAnalytics } from "../components/landing-analytics";
import { AdConsentProvider } from "../components/ad-consent";
import { AD_CONSENT_FEATURE, posthogPersistenceExpression } from "../lib/ad-consent";
import { posthogInitScript } from "../lib/posthog-snippet";
import { landingFeatureEnabled } from "../lib/den-features";
import { baseOpenGraph, baseTwitter } from "../lib/seo";

const posthogEnabled = process.env.VERCEL_ENV === "production";

const organizationSchema = {
  "@context": "https://schema.org",
  "@type": "Organization",
  name: "OpenWork",
  legalName: "Different AI",
  url: "https://openworklabs.com",
  logo: "https://openworklabs.com/openwork-mark.svg",
  sameAs: ["https://github.com/different-ai/openwork"]
};

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap"
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap"
});

export const metadata = {
  metadataBase: new URL("https://openworklabs.com"),
  title: "OpenWork — Free, open-source Claude Cowork alternative",
  description:
    "Free, open-source desktop AI agent app for macOS, Windows, and Linux. Any model, your own keys. Share skills and MCPs with your team.",
  alternates: {
    canonical: "/"
  },
  robots: {
    index: true,
    follow: true
  },
  openGraph: baseOpenGraph,
  twitter: baseTwitter
};

const protectedRoutes = [
  { path: "/api/enterprise-contact", method: "POST" as const },
  { path: "/api/app-feedback", method: "POST" as const },
  { path: "/api/download-link", method: "POST" as const },
  { path: "/api/christmas-apply", method: "POST" as const },
];

export default async function RootLayout({
  children
}: {
  children: React.ReactNode;
}) {
  const [github, adConsent] = await Promise.all([getGithubData(), landingFeatureEnabled(AD_CONSENT_FEATURE)]);
  return (
    <html lang="en" className={`${inter.variable} ${jetbrains.variable}`}>
      <head>
        <StructuredData data={organizationSchema} />
        <BotIdClient protect={protectedRoutes} />
        {posthogEnabled ? (
          <Script
            id="posthog-init"
            strategy="beforeInteractive"
            dangerouslySetInnerHTML={{
            __html: posthogInitScript(POSTHOG_PROJECT_KEY, adConsent ? posthogPersistenceExpression() : undefined)
            }}
          />
        ) : null}
      </head>
      <body className="overflow-x-hidden antialiased">
        <WebMcpProvider />
        <LandingAnalytics />
        <AdConsentProvider enabled={adConsent}>
          <DownloadProvider installers={github.installers}><>{children}</></DownloadProvider>
        </AdConsentProvider>
      </body>
    </html>
  );
}
