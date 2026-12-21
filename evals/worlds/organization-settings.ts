import type { Seed } from "@openwork/env";
import { enableOrganizationCapabilities } from "./organization-capabilities.ts";
import { denForAppWeb, signedInAppWeb } from "./signed-in-app-web.ts";

type MembersPaint = { headingMs: number | null; directoryMs: number | null };
declare global {
  interface Window {
    __membersPaint?: MembersPaint;
  }
}

// An input timestamp and two animation frames around each visible change give a
// repeatable paint estimate without including test-runner or CDP round trips.
function membersPaint(seed: Seed, app: Parameters<Seed["evalIn"]>[0]) {
  return {
    watchMembers: () => seed.evalIn(app, () => {
      document.addEventListener("click", (event) => {
        const started = event.timeStamp;
        const marks: MembersPaint = { headingMs: null, directoryMs: null };
        window.__membersPaint = marks;
        const frame = () => {
          if (performance.now() - started > 90_000 || window.__membersPaint !== marks) return;
          const main = document.querySelector("main");
          const selected = document.querySelector('[aria-current="page"][href$="/members"]');
          const heading = [...document.querySelectorAll<HTMLElement>("h1,h2,[role=heading]")]
            .some(el => el.offsetHeight > 0 && el.innerText.trim() === "Members");
          if (selected && heading && marks.headingMs === null) {
            requestAnimationFrame(() => { marks.headingMs ??= Math.round(performance.now() - started); });
          }
          if (main?.innerText.includes("Studio Teammate") && marks.directoryMs === null) {
            requestAnimationFrame(() => { marks.directoryMs ??= Math.round(performance.now() - started); });
          }
          if (marks.headingMs === null || marks.directoryMs === null) requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }, { once: true, capture: true });
    }),
    membersPaint: () => seed.evalIn(app, () => window.__membersPaint),
  };
}

const org = {
  name: "Example Studio",
  admin: { name: "Studio Owner" },
  members: { member: { name: "Studio Teammate" } },
};

export async function organizationSettingsWeb(seed: Seed) {
  const { den, webPort } = await denForAppWeb(seed, { web: true, org });
  const id = await enableOrganizationCapabilities(seed, den.admin, { orgSettingsNavigation: true });
  const { app } = await signedInAppWeb(seed, { den, webPort, name: "organization-settings", workspacePath: seed.tmpPath("organization-settings"), engine: "v2", headless: true });
  const dashboard = await seed.web({
    den, signedInAs: den.admin, startPath: "/dashboard/org-settings",
    headless: true, viewport: { width: 1280, height: 900 },
  });
  return {
    den, app, dashboard, ...membersPaint(seed, app),
    enable: () => enableOrganizationCapabilities(seed, den.admin, { organizationSetting: true }, id),
  };
}

export async function organizationSettingsDesktop(seed: Seed) {
  const den = await seed.den({ web: true, org });
  await enableOrganizationCapabilities(seed, den.admin, { organizationSetting: true });
  const app = await seed.desktop({ den, as: "admin", workspace: false });
  return { den, app, ...membersPaint(seed, app) };
}
