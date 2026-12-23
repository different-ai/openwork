import type { Seed } from "@openwork/env";
import { denFetch } from "@openwork/behaviors";
import { captureElement, freezeMotion, hideDevOverlays } from "@openwork/cdp";
import { writeFile } from "node:fs/promises";
import { gate } from "../docs-shots/gate.ts";
import { captureUntil } from "../docs-shots/loop.ts";
import { isRecord, records, stringField } from "./library.ts";

export async function connectorProvisioning(seed: Seed) {
  const den = await seed.den({
    web: true,
    org: {
      name: "Fieldnotes Studio",
      admin: { name: "Alex Rivera" },
      members: { recruiter: { name: "Maya Chen", email: "maya@fieldnotes.example" }, other: { name: "Eli Kim" } },
    },
    mocks: { hiring: seed.mock({ isolatedProcessEnv: true }) },
  });
  const params = new URLSearchParams({ name: "Hiring", url: den.mocks.hiring.mcpUrl });
  const web = await seed.web({ den, signedInAs: den.admin, startPath: `/dashboard/mcp-connections/new/custom?${params}`,
    headless: true, viewport: { width: 1280, height: 1280 } });

  async function assigned(member: typeof den.admin) {
    const result = await seed.api(member, "/v1/mcp-connections?scope=usable");
    if (!result.response.ok || !isRecord(result.body)) throw new Error("Could not check the member's connectors.");
    return records(result.body.connections).find(row => row.name === "Hiring");
  }
  return {
    web,
    ashby: new URL("/dashboard/mcp-connections/new/ashby", den.ref.webUrl).href,
    async capture(name: "ashby-permissions" | "ashby-assignment", expect: string[]) {
      await hideDevOverlays(web);
      await freezeMotion(web);
      await captureUntil(web, gate({ expect, never: ["Checking Ashby", "Loading…"] }));
      const page = name === "ashby-permissions" ? "connector-route" : "connector-assignment";
      const png = await captureElement(web, `[data-testid="${page}"] > div`, 28);
      await writeFile(new URL(`../../packages/docs/images/add-a-connector/${name}.png`, import.meta.url), png);
    },
    async assignment() {
      const [recipient, outsider, owner] = await Promise.all([assigned(den.members.recruiter), assigned(den.members.other), assigned(den.admin)]);
      if (!recipient || !recipient.id) throw new Error("The recruiter did not receive the connector.");
      const start = await seed.api(den.members.recruiter, `/v1/mcp-connections/${recipient.id}/connect/start`);
      const url = new URL(stringField(start.body, "authorizeUrl") ?? "");
      if (url.origin !== new URL(den.mocks.hiring.url).origin) throw new Error("Unexpected OAuth provider.");
      const redirect = await fetch(url, { redirect: "manual" });
      const location = redirect.headers.get("location");
      if (!location || ![den.ref.apiUrl, den.ref.webUrl].some(base => new URL(base).origin === new URL(location, url).origin)) {
        throw new Error("Expected a callback to the private Den.");
      }
      const callbackUrl = new URL(location, url);
      // Keep the one-use callback query out of step labels.
      const callback = await denFetch(den.members.recruiter, callbackUrl.pathname + callbackUrl.search, {
        headers: { authorization: `Bearer ${den.members.recruiter.token}` },
      });
      if (!callback.response.ok) throw new Error("The recruiter's OAuth callback failed.");
      const signedIn = await assigned(den.members.recruiter);
      return { outsider: Boolean(outsider), adminSignedIn: Boolean(owner?.connectedForMe), recipientSignedIn: signedIn?.connectedForMe === true, scopes: url.searchParams.get("scope") };
    },
  };
}
