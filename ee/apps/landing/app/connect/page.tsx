import { DemoFrame } from "../../components/lp-demo-frame";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Plug } from "lucide-react";

import { BrandLogo } from "../../components/lp-brand-logos";
import { LpConnectConsole } from "../../components/lp-connect-console";
import { LpUpdateExample } from "../../components/lp-update-example";
import {
  CLOUD_SIGNUP_URL,
  LpFact,
  LpMarkGrid,
  LpProductCta,
  LpProductHeading,
  LpProductHero,
  LpProductShell,
  LpTiers,
  salesCallHref
} from "../../components/lp-product-page";
import {
  GoogleMark,
  LinearMark,
  MicrosoftMark,
  SkillMark,
  SlackMark
} from "../../components/lp-service-marks";
import { getGithubData } from "../../lib/github";
import { withSocialMetadata } from "../../lib/seo";

export const metadata: Metadata = withSocialMetadata({
  title: "OpenWork Connect — share apps and skills with your team",
  description:
    "Connect Slack, Google Drive and other apps to OpenWork. Share repeatable tasks with your team and use them in compatible AI assistants through one MCP gateway.",
  alternates: { canonical: "/connect" }
});

const MCP_CTA = { href: "#setup", label: "Get MCP link" };
const GUIDE_LINK = "underline underline-offset-4 hover:text-[var(--lp-ink)]";

function ConnectActions() {
  return (
    <div className="flex flex-wrap gap-3">
      <a href={MCP_CTA.href} className="lp-pill-primary">{MCP_CTA.label}</a>
      <a href="#sharing" className="lp-pill-secondary">Share with your team</a>
    </div>
  );
}

export default async function ConnectPage() {
  const github = await getGithubData();
  const callHref = salesCallHref();

  return (
    <LpProductShell
      stars={github.stars}
      callHref={callHref}
      active="connect"
      current="mcp-gateway"
      mobilePrimary={MCP_CTA}
    >
      <LpProductHero
        id="connect-heading"
        label="OpenWork Connect"
        badge="Free for up to 5 users"
        lines={["Give your agent access to your apps."]}
        sub="Connect your apps and choose who can use them. A shared skill turns the same steps into a task your team can repeat."
        actions={<ConnectActions />}
      >
        <DemoFrame label="OpenWork Connect preview" hint="Share Google Drive with Marketing and watch the draft change.">
          <LpUpdateExample />
        </DemoFrame>
      </LpProductHero>

      <section id="sharing" aria-labelledby="sharing-heading" className="mt-24 scroll-mt-28 md:mt-32">
        <LpProductHeading
          id="sharing-heading"
          label="Team sharing"
          lines={["Share apps and skills with your team."]}
        />
        <div className="mt-8 grid gap-8 md:grid-cols-3">
          <LpFact title="1. Add a connector">
            Admins and anyone with Manage connections permission can open <a href={`${CLOUD_SIGNUP_URL}/dashboard/mcp-connections`} className={GUIDE_LINK}>Manage › Connectors</a> and choose Add connector.
          </LpFact>
          <LpFact title="2. Choose who can use it">
            Pick how people sign in, then select your team under Who can use it. You can also <a href="/docs/start-here/do-work-with-it/share-your-setup#share-skills" className={GUIDE_LINK}>share a skill you made</a> from My Library.
          </LpFact>
          <LpFact title="3. Connect as a teammate">
            Open <a href={`${CLOUD_SIGNUP_URL}/dashboard/your-connections`} className={GUIDE_LINK}>Your Connections</a> and <a href="/docs/cloud/share-with-your-team/connect-your-own-account" className={GUIDE_LINK}>sign in with your own account</a> if prompted. If the app is missing, ask an admin for access.
          </LpFact>
        </div>
        <p className="mt-4 text-sm leading-[22px] text-[var(--lp-body)]">
          <a href="/docs/cloud/share-with-your-team/connectors" className={GUIDE_LINK}>Read the connector sharing guide</a>
        </p>
        <div className="mt-10 flex flex-col items-stretch gap-6 rounded-[20px] bg-[var(--lp-tonal)] p-5 md:p-8 lg:flex-row lg:items-center lg:gap-0">
          <SkillCard />
          <div className="flex items-center justify-center lg:flex-1" aria-hidden="true">
            <span className="hidden h-px flex-1 bg-[#9FB0C3] lg:block" />
            <span className="mono rounded-full bg-white px-3 py-1.5 text-[11px] text-[var(--lp-ink)] shadow-[0_0_0_1px_rgba(1,22,39,0.1)]">
              OpenWork Connect
            </span>
            <span className="hidden h-px flex-1 bg-[#9FB0C3] lg:block" />
          </div>
          <ul className="flex flex-col gap-2.5 lg:w-[380px] lg:shrink-0" aria-label="Teammates using the shared skill">
            <TeammateRow mark={<BrandLogo name="claude" className="h-4 w-4 text-[#D97757]" />} who="Priya" app="Claude Code" />
            <TeammateRow mark={<BrandLogo name="cursor" className="h-4 w-4 text-[#111]" />} who="Jordan" app="Cursor" />
            <TeammateRow mark={<BrandLogo name="openai" className="h-4 w-4 text-[#111]" />} who="Sam" app="Codex" />
          </ul>
        </div>
      </section>

      <section aria-labelledby="connections-heading" className="mt-24 md:mt-28">
        <LpProductHeading
          id="connections-heading"
          label="Connections"
          lines={["Which apps can your team use?"]}
          aside="Admins choose who can use each connection. Team members sign in when the app requires it."
          size="small"
        />
        <LpMarkGrid label="Connections" items={CONNECTIONS} />
      </section>

      <section id="setup" aria-labelledby="setup-heading" className="mt-20 scroll-mt-28">
        <LpProductHeading id="setup-heading" label="Optional MCP setup" lines={["Use OpenWork in another AI assistant."]} size="small" />
        <div className="mt-6">
          <LpConnectConsole />
        </div>
        <ol className="mt-5 list-decimal space-y-1 pl-5 text-sm leading-[22px] text-[var(--lp-body)]">
          <li>Add OpenWork as a remote MCP server using the URL or the setup steps for your assistant above.</li>
          <li>Sign in through your browser and choose your OpenWork organization.</li>
          <li>Try asking, “Which OpenWork organization am I connected to?”</li>
        </ol>
        <p className="mt-3 text-sm leading-[22px] text-[var(--lp-body)]">
          <a href="/docs/start-here/connect-openwork-mcp" className={GUIDE_LINK}>See setup steps for your assistant</a>
        </p>
      </section>

      <LpTiers
        id="pricing-heading"
        tiers={[
          { name: "Solo", price: "Free", note: "Just you, every client you use." },
          { name: "Team", price: "$10 per user a month", note: "The Free plan covers up to 5 users." },
          { name: "Enterprise", price: "$25 per user a month", note: "SCIM, audit and your own hosting." }
        ]}
      />

      <LpProductCta heading="Use your apps in the assistant you already work in." note="Free for teams of up to 5.">
        <ConnectActions />
      </LpProductCta>
    </LpProductShell>
  );
}

type Connection = { name: string; mark: ReactNode };

const CONNECTIONS: Connection[] = [
  { name: "Google Workspace", mark: <GoogleMark className="h-5 w-5" /> },
  { name: "Microsoft 365", mark: <MicrosoftMark className="h-5 w-5" /> },
  { name: "Linear", mark: <LinearMark className="h-5 w-5" /> },
  { name: "Slack", mark: <SlackMark className="h-5 w-5" /> },
  { name: "Notion", mark: <BrandLogo name="notion" className="h-5 w-5 text-[#111]" /> },
  { name: "GitHub", mark: <BrandLogo name="github" className="h-5 w-5 text-[#111]" /> },
  { name: "HubSpot", mark: <BrandLogo name="hubspot" className="h-5 w-5 text-[#FF7A59]" /> },
  { name: "Any MCP server", mark: <Plug className="h-5 w-5 text-[var(--lp-ink)]" strokeWidth={1.5} aria-hidden="true" /> }
];

function SkillCard() {
  return (
    <div className="flex flex-col rounded-[14px] bg-white shadow-[0_0_0_1px_rgba(1,22,39,0.08),0_12px_24px_-16px_rgba(1,22,39,0.2)] lg:w-[400px] lg:shrink-0">
      <div className="flex items-center justify-between border-b border-[#F0F1F3] px-4 py-3.5">
        <span className="flex items-center gap-2 text-sm font-medium text-[#111827]">
          <SkillMark className="h-[18px] w-[18px]" /> Weekly update
        </span>
        <span className="text-xs text-[#6B7280]">Shared skill</span>
      </div>
      <ol className="list-decimal space-y-1 px-9 py-4 text-sm text-[#374151]">
        <li>Find closed issues in Linear.</li>
        <li>Add the latest numbers from Drive.</li>
        <li>Ask before posting to #launch.</li>
      </ol>
      <div className="flex flex-wrap items-center gap-2.5 border-t border-[#F0F1F3] px-4 py-3">
        <span className="text-xs text-[#4B5563]">Who can use it</span>
        <span className="flex h-[30px] items-center rounded-lg px-2.5 text-xs text-[#111827] shadow-[0_0_0_1px_#E5E7EB]">
          Everyone in the organization
        </span>
        <span className="flex h-[30px] items-center rounded-lg bg-[var(--lp-ink)] px-3 text-xs text-white">Share</span>
      </div>
    </div>
  );
}

function TeammateRow({ mark, who, app }: { mark: ReactNode; who: string; app: string }) {
  return (
    <li className="flex flex-col gap-2 rounded-xl bg-white px-4 py-3.5 shadow-[0_0_0_1px_rgba(1,22,39,0.08)]">
      <span className="flex items-center gap-2">
        {mark}
        <span className="text-[13px] font-medium text-[#111827]">{who}</span>
        <span className="text-xs text-[#6B7280]">in {app}</span>
      </span>
      <span className="mono text-xs text-[#047857]">● openwork · Used Weekly update skill</span>
    </li>
  );
}
