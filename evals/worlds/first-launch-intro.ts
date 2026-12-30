import type { Seed } from "@openwork/env";
import { desktop } from "@openwork/hosts";

/** Not seed.desktop(): it creates a workspace first, and by then the first launch is over. */
export async function firstLaunchIntroWorld(seed: Seed) {
  const den = await seed.den({ web: false, org: { name: "Example workspace", admin: { name: "Workspace owner" } } });
  const feature = await seed.api(den.admin, "/v1/admin/features/firstLaunchIntro", { method: "PUT", body: JSON.stringify({ enabled: true }) });
  if (!feature.response.ok) throw new Error(`Could not turn on the intro: ${feature.response.status}`);
  const app = await desktop({ name: "first-launch-intro", bootstrap: { baseUrl: den.ref.webUrl, apiBaseUrl: den.ref.apiUrl, requireSignin: false } });
  return { app, den, async [Symbol.asyncDispose]() { await app[Symbol.asyncDispose](); } };
}
