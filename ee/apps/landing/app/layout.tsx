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
import { AD_CONSENT_FEATURE } from "../lib/ad-consent";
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
            id="posthog"
            strategy="beforeInteractive"
            dangerouslySetInnerHTML={{
            __html: `!function(t,e){var o,n,p,r;e.__SV||(window.posthog && window.posthog.__loaded)||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o="init rs ls wi ns us ts ss capture calculateEventProperties vs register register_once register_for_session unregister unregister_for_session gs getFeatureFlag getFeatureFlagPayload getFeatureFlagResult isFeatureEnabled reloadFeatureFlags updateFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSurveysLoaded onSessionId getSurveys getActiveMatchingSurveys renderSurvey displaySurvey cancelPendingSurvey canRenderSurvey canRenderSurveyAsync identify setPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException startExceptionAutocapture stopExceptionAutocapture loadToolbar get_property getSessionProperty fs ds createPersonProfile setInternalOrTestUser ps Qr opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing get_explicit_consent_status is_capturing clear_opt_in_out_capturing hs debug M cs getPageViewId captureTraceFeedback captureTraceMetric Kr".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
    posthog.init('${POSTHOG_PROJECT_KEY}', {
        api_host: '/ow',
        ui_host: 'https://us.posthog.com',
        defaults: '2025-11-30',
        person_profiles: 'identified_only',
    })`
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
