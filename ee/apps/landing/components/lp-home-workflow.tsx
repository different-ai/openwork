import Image from "next/image";

import { LpArrowLink, LpSectionHeader } from "./lp-primitives";
import { GoogleMark, LinearMark, LiteLlmMark, MicrosoftMark, SlackMark } from "./lp-service-marks";

const markSize = "size-5 object-contain sm:size-7";
const gateways = [
  {
    id: "ai-gateway",
    label: "AI Gateway",
    heading: "Pick your inference.",
    description: "Use your provider or existing AI gateway. Choose from hundreds of models.",
    href: "/ai-gateway",
    more: "Explore AI Gateway",
    docs: "/docs/ai-gateway/provider-support",
    check: "Check model compatibility",
    brands: [
      { name: "Concentrate AI", mark: <Image src="/providers/concentrate.png" width={28} height={28} unoptimized alt="" className={markSize} /> },
      { name: "LiteLLM", mark: <LiteLlmMark className={markSize} /> },
      { name: "OpenRouter", mark: <Image src="/providers/openrouter.svg" width={28} height={28} unoptimized alt="" className={markSize} /> },
      { name: "Amazon Bedrock", mark: <Image src="/providers/amazon-bedrock.svg" width={28} height={28} unoptimized alt="" className={markSize} /> }
    ]
  },
  {
    id: "mcp-gateway",
    label: "MCP Gateway",
    heading: "Work with your tools.",
    description: "Connect your apps, internal tools or an existing MCP gateway.",
    href: "/connect",
    more: "Explore OpenWork Connect",
    docs: "/docs/cloud/share-with-your-team/mcp-server-compatibility",
    check: "Check MCP compatibility",
    brands: [
      { name: "Microsoft 365", mark: <MicrosoftMark className={markSize} /> },
      { name: "Slack", mark: <SlackMark className={markSize} /> },
      { name: "Google Workspace", mark: <GoogleMark className={markSize} /> },
      { name: "Linear", mark: <LinearMark className={markSize} /> }
    ]
  }
];

export function LpHomeWorkflow() {
  return (
    <div className="mt-12 text-[var(--lp-ink)] lg:mt-28">
      <div className="grid gap-10 border-y border-[var(--lp-border)] py-9 lg:grid-cols-2 lg:gap-16 lg:py-16">
        {gateways.map(({ id, heading, label, description, brands, href, more, docs, check }) => (
          <section key={id} id={id} aria-labelledby={`${id}-heading`} className="flex scroll-mt-28 flex-col">
            <LpSectionHeader id={`${id}-heading`} label={label} heading={heading} />
            <p className="mb-7 mt-4 max-w-lg flex-1 text-[17px] leading-relaxed text-[var(--lp-body)]">{description}</p>
            <ul className="grid grid-cols-[auto_auto] justify-start gap-x-3 gap-y-5 text-[13px] font-medium tracking-tight min-[375px]:gap-x-6 min-[375px]:text-[15px] sm:gap-x-12 sm:text-[17px]">
              {brands.map(({ name, mark }) => (
                <li key={name} className="inline-flex items-center gap-1.5 sm:gap-2.5">{mark}{name}</li>
              ))}
            </ul>
            <div className="mt-7 flex flex-wrap gap-x-6 gap-y-3">
              <LpArrowLink href={docs}>{check}</LpArrowLink>
              <LpArrowLink href={href}>{more}</LpArrowLink>
            </div>
          </section>
        ))}
      </div>

      <section id="cloud-app" aria-labelledby="workbot-heading" className="mt-16 grid scroll-mt-28 items-center gap-10 lg:mt-24 lg:grid-cols-2 lg:gap-20">
        <div>
          <LpSectionHeader id="workbot-heading" label="Workbot on the web" heading="Away from your desk? Ask Workbot." />
          <p className="my-5 text-[17px] leading-relaxed text-[var(--lp-body)]">
            Check in from a browser. Where enabled, My bot sends meeting prep in Slack.
          </p>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            <LpArrowLink href="/cloud#workbot">Explore Workbot</LpArrowLink>
            <LpArrowLink href="/docs/workbot/my-bot">Meet My bot</LpArrowLink>
          </div>
        </div>
        <figure className="rounded-3xl bg-[var(--lp-tonal)] p-5 sm:p-8">
          <figcaption className="mb-6 text-sm text-[var(--lp-muted)]">Workbot · Monday, 9:40 AM</figcaption>
          <blockquote className="ml-auto max-w-[85%] rounded-2xl rounded-br-sm bg-white px-4 py-3 text-[16px] leading-6">
            Which invoices did Finance ask me to check?
          </blockquote>
          <div className="mt-6 text-[16px] leading-6">
            <strong className="font-medium">Workbot</strong>
            <p className="mt-1">Finance flagged two duplicate invoices in the April batch. They’re waiting for your review.</p>
            <span className="mt-4 flex items-center gap-2 text-sm text-[var(--lp-body)]"><SlackMark className="size-4" />Slack · #finance</span>
          </div>
        </figure>
      </section>
    </div>
  );
}
