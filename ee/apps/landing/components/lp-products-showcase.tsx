import { LpDemoDesktop } from "./lp-demo-desktop";
import { LpPreviewFrame } from "./lp-product-page";
import { LpArrowLink, LpSectionHeader } from "./lp-primitives";
import { workflowGuide } from "../lib/cowork-workflows";

export function LpProductsShowcase() {
  return (
    <section id="products" aria-labelledby="products-heading" className="mt-20 scroll-mt-24 lg:mt-28">
      <div id="desktop-app" className="scroll-mt-28">
        <LpSectionHeader
          id="products-heading"
          label="OpenWork Desktop"
          heading="From spreadsheet to dashboard."
          right={<LpArrowLink href={workflowGuide}>Coming from Claude Cowork?</LpArrowLink>}
        />
        <p className="mb-8 mt-4 max-w-2xl text-[17px] leading-relaxed text-[var(--lp-body)]">
          Open the interactive artifact below to compare clients.
        </p>
        <LpPreviewFrame label="Try OpenWork Desktop" tall>
          <LpDemoDesktop />
        </LpPreviewFrame>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
          <LpArrowLink href="/desktop">See what else Desktop can do</LpArrowLink>
        </div>
      </div>
    </section>
  );
}
