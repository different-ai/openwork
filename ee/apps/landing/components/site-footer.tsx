import Link from "next/link";
import { CookieSettingsButton } from "./ad-consent";
import { OpenCodeLogo } from "./opencode-logo";
import { SocTypeIIBadge } from "./soc-type-ii-badge";
import { TRUST_CENTER_URL } from "../lib/trust-center";

export function SiteFooter() {
  return (
    <footer className="pt-10 text-sm text-gray-500">
      <div className="flex flex-col items-start gap-6 border-t border-[var(--lp-border)] pt-10">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 md:gap-x-8">
          <Link href="/desktop" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Desktop
          </Link>
          <Link href="/workbot" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Workbot
          </Link>
          <Link href="/connect" className="whitespace-nowrap transition-colors hover:text-gray-800">
            MCP Gateway
          </Link>
          <Link href="/ai-gateway" className="whitespace-nowrap transition-colors hover:text-gray-800">
            AI Gateway
          </Link>
          <Link href="/cloud" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Cloud
          </Link>
          <Link href="/dashboard" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Dashboard
          </Link>
          <Link href="/enterprise" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Enterprise
          </Link>
          <Link href="/pricing" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Pricing
          </Link>
          <Link href="/download" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Download
          </Link>
          <Link href="/docs" target="_blank" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Docs
          </Link>
          <Link href="/roadmap" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Roadmap
          </Link>
          <Link href="/guides" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Guides
          </Link>
          <Link href="/alternatives/claude-cowork" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Claude Cowork alternatives
          </Link>
          <Link href="/shadow-ai" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Shadow AI governance
          </Link>
          <Link href="/ai-governance" className="whitespace-nowrap transition-colors hover:text-gray-800">
            AI governance
          </Link>
          <Link href="/sovereign-ai" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Sovereign AI
          </Link>
          <Link href="/contact" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Contact
          </Link>
          <a
            href={TRUST_CENTER_URL}
            target="_blank"
            rel="noreferrer"
            className="whitespace-nowrap transition-colors hover:text-gray-800"
          >
            Trust Center
          </a>
          <Link href="/privacy" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Privacy
          </Link>
          <Link href="/terms" className="whitespace-nowrap transition-colors hover:text-gray-800">
            Terms
          </Link>
          <CookieSettingsButton className="whitespace-nowrap transition-colors hover:text-gray-800" />
          <div className="whitespace-nowrap">© 2026 Different AI</div>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <div className="flex items-center gap-2 whitespace-nowrap text-xs">
            <span>Powered by</span>
            <a
              href="https://opencode.ai"
              aria-label="OpenCode"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center text-gray-500 transition-colors hover:text-gray-800"
            >
              <OpenCodeLogo className="h-3 w-auto" />
            </a>
          </div>
          <a
            href={TRUST_CENTER_URL}
            target="_blank"
            rel="noreferrer"
            aria-label="SOC 2 Type II. View Trust Center"
            className="inline-flex shrink-0 items-center text-gray-600 transition-opacity hover:opacity-80"
          >
            <SocTypeIIBadge className="h-14 w-14" />
            <span className="sr-only">SOC 2 Type II</span>
          </a>
        </div>
      </div>
    </footer>
  );
}
