"use client";

import { dashboardLocation, openDashboardUrl } from "../../_lib/dashboard-host";
import { DenButton } from "../../_components/ui/button";
import { markFeatureUsed } from "../../_lib/feature-usage";

function restoreSection(nav: HTMLElement | null) {
  if (!nav) return;
  const hash = dashboardLocation().hash;
  if (!hash) return;
  if (hash === "#computers" || hash === "#sandboxes") {
    const destination = nav.dataset.computerSettings;
    if (destination) {
      openDashboardUrl(destination + hash, true);
      return;
    }
    if (hash === "#computers") return;
  }
  const link = Array.from(nav.querySelectorAll("a")).find((item) => item.hash === hash);
  if (link) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
}

export function OrgSettingsLinks({
  sections,
  computerSettings,
}: {
  computerSettings?: string;
  sections: readonly { id: string; label: string }[];
}) {
  if (sections.length === 0) return null;

  return (
    <nav ref={restoreSection} data-computer-settings={computerSettings} aria-label="On this page" className="mb-6">
      <p className="mb-1 text-[12px] font-medium text-[var(--dls-text-secondary)]">On this page</p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {sections.map(({ id, label }) => (
          <li key={id}>
            <DenButton
              href={`#${id}`}
              variant="ghost"
              size="inline"
              className="hover:underline focus-visible:underline"
              onClick={() => markFeatureUsed("orgSettingsNavigation")}
            >
              {label}
            </DenButton>
          </li>
        ))}
      </ul>
    </nav>
  );
}
