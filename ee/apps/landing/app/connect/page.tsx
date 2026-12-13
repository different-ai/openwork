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

export default async function ConnectPage() {
  const github = await getGithubData();
  const callHref = salesCallHref();

  return (
    <LpProductShell
      stars={github.stars}
      callHref={callHref}
      active="connect"
      current="mcp-gateway"
      mobilePrimary={{ href: CLOUD_SIGNUP_URL, label: "Get started for free" }}
    >
      <LpProductHero
        id="connect-heading"
        label="OpenWork Connect"
        badge="Free for up to 5 users"
        lines={["Stop copying information", "from app to app."]}
        sub="Connect the apps you use. OpenWork can pull the latest numbers from Drive, draft a report and ask before posting it in Slack."
        actions={
          <div className="flex flex-wrap gap-3">
            <a href={CLOUD_SIGNUP_URL} className="lp-pill-primary">Open OpenWork Cloud</a>
            <a href="#setup" className="lp-pill-secondary">Use with another AI assistant</a>
          </div>
        }
      >
        <div className="grid items-center gap-8 lg:grid-cols-[1fr_1.3fr] lg:gap-16">
          <div>
            <h2 className="text-3xl font-medium tracking-tight">“Draft our weekly update.”</h2>
            <p className="mt-4 text-[17px] leading-7 text-[var(--lp-body)]">
              A <strong className="font-medium text-[var(--lp-ink)]">connector</strong> lets OpenWork use an app you authorize. A <strong className="font-medium text-[var(--lp-ink)]">skill</strong> tells it which steps to follow each time you ask.
            </p>
          </div>
          <LpUpdateExample />
        </div>
      </LpProductHero>

      <section aria-labelledby="sharing-heading" className="mt-24 md:mt-32">
        <LpProductHeading
          id="sharing-heading"
          label="Skill sharing"
          lines={["Share the instructions, not your login."]}
          aside="Choose who gets the skill. With individual sign-in, each teammate connects their own accounts and uses their own access."
        />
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
        <div className="mt-8 grid gap-8 md:grid-cols-3">
          <LpFact title="Loaded when it's needed">
            Your assistant can find the weekly update by name and read the instructions when you ask for it.
          </LpFact>
          <LpFact title="Edits reach everyone">
            Add a step to the shared skill and teammates get the change the next time they use it.
          </LpFact>
          <LpFact title="Access checked on every call">
            Share with a person, a team or everyone. Remove someone and their agent loses the skill.
          </LpFact>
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
        <LpProductHeading id="setup-heading" label="Optional setup · MCP Gateway" lines={["Already work in Claude Code, Cursor or Codex?"]} size="small" />
        <p className="mb-7 mt-4 max-w-2xl text-[17px] leading-7 text-[var(--lp-body)]">
          You can use the same approved tools and skills there. Choose your assistant below, add OpenWork using its setup instructions, then sign in through your browser. If you only use OpenWork, skip this step.
        </p>
        <LpConnectConsole />
      </section>

      <LpTiers
        id="pricing-heading"
        tiers={[
          { name: "Solo", price: "Free", note: "Just you, every client you use." },
          { name: "Team", price: "$10 per user a month", note: "The Free plan covers up to 5 users." },
          { name: "Enterprise", price: "Talk to us", note: "SCIM, audit and your own hosting." }
        ]}
      />

      <LpProductCta heading="Connect your first app." note="Free for teams of up to 5.">
        <div className="flex flex-wrap gap-3">
          <a href={CLOUD_SIGNUP_URL} className="lp-pill-primary">Open OpenWork Cloud</a>
          <a href="/docs/cloud/share-with-your-team/connectors" className="lp-pill-secondary">Read the setup guide</a>
        </div>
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
