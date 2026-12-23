import type { Metadata } from "next";
import { LpProductShell, salesCallHref } from "../../components/lp-product-page";
import { LpArrowLink } from "../../components/lp-primitives";
import { WorkbotPreview } from "../../components/lp-workbot-preview";
import { workflowGuide } from "../../lib/cowork-workflows";
import { getGithubData } from "../../lib/github";
import { withSocialMetadata } from "../../lib/seo";

export const metadata: Metadata = withSocialMetadata({
  title: "Workbot — Personal and proactive agents | OpenWork",
  description: "Ask Workbot about your connected apps in a browser. See how My bot can send private meeting prep and reminders in Slack before you ask.",
  alternates: { canonical: "/workbot" }
});

const workbotHref = "https://chat.openworklabs.com/";

const paths = [
  { title: "Start a conversation", detail: "Open Workbot, sign in and choose your workspace if asked. Paste the starter prompt into chat. If Workbot isn’t available, check with your admin.", href: "/docs/workbot/overview", action: "Browser setup" },
  { title: "Ask in Slack", detail: "When the Slack assistant is enabled, link your account. Mention @openwork in a thread or send a direct message.", href: "/docs/slack/overview", action: "Slack setup" },
  { title: "Get a private reminder", detail: "If My bot is available, choose the apps it can read and your working hours. It sends a Slack DM when something needs your attention.", href: "/docs/workbot/my-bot", action: "Choose what My bot checks" }
];

export default async function WorkbotPage() {
  const github = await getGithubData();
  return (
    <LpProductShell stars={github.stars} callHref={salesCallHref()} active="workbot" current="workbot" mobilePrimary={{ href: workbotHref, label: "Open Workbot" }}>
      <section aria-labelledby="workbot-heading" className="grid items-center gap-10 pb-16 pt-10 md:py-20 lg:grid-cols-[0.9fr_1.1fr] lg:gap-16">
        <div>
          <h1 id="workbot-heading" className="text-[54px] font-medium leading-none tracking-[-0.055em] md:text-[80px]">Workbot</h1>
          <p className="mt-4 text-2xl leading-tight tracking-[-0.035em] md:text-3xl">Personal and proactive agents</p>
          <p className="mt-5 max-w-md text-[17px] leading-7 text-[var(--lp-body)]">
            Start a chat in your browser. Paste in a few notes and get a plan back. Connect your apps when you want Workbot to check a file or flag an unanswered request.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-4">
            <a className="lp-pill-primary" href={workbotHref}>Open Workbot</a>
            <LpArrowLink href="#setup">How to get started</LpArrowLink>
          </div>
          <p className="mt-4 text-sm text-[var(--lp-muted)]">Sign in to chat. You can skip connecting apps for now.</p>
        </div>
        <figure>
          <figcaption className="mb-3 text-[13px] text-[var(--lp-muted)]">Try an example · Sample data</figcaption>
          <WorkbotPreview />
        </figure>
      </section>
      <section id="setup" aria-labelledby="setup-heading" className="scroll-mt-28 border-t border-[var(--lp-border)] pt-12">
        <h2 id="setup-heading" className="text-3xl font-medium tracking-tight">Where to start</h2>
        <div className="mt-8 grid gap-8 md:grid-cols-3">
          {paths.map(({ title, detail, href, action }) => (
            <div key={title} className="flex flex-col items-start">
              <h3 className="text-lg font-medium">{title}</h3>
              <p className="mb-4 mt-2 flex-1 text-[15px] leading-6 text-[var(--lp-body)]">{detail}</p>
              <LpArrowLink href={href}>{action}</LpArrowLink>
            </div>
          ))}
        </div>
      </section>
      <div className="mt-12 divide-y divide-[var(--lp-border)] border-y border-[var(--lp-border)] text-[var(--lp-body)]">
        <details className="py-5">
          <summary className="cursor-pointer font-medium text-[var(--lp-ink)]">Do I need OpenWork Web?</summary>
          <p className="mt-3 max-w-2xl leading-7">No. Workbot is a browser chat with its own history. <a className="underline underline-offset-4" href="/cloud#web">OpenWork Web</a> is a separate paid add-on for the full workspace in a browser.</p>
        </details>
        <details className="py-5">
          <summary className="cursor-pointer font-medium text-[var(--lp-ink)]">Can I create my own agent?</summary>
          <p className="mt-3 max-w-2xl leading-7">Custom personal agents are in private alpha. My bot is rolling out separately for meeting prep and reminders. <a className="underline underline-offset-4" href="/docs/agents/overview">Read about personal agents</a>.</p>
        </details>
      </div>
      <div className="mt-8"><LpArrowLink href={workflowGuide}>Coming from Claude? Compare workflows</LpArrowLink></div>
    </LpProductShell>
  );
}
