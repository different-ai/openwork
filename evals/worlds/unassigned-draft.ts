import type { Seed } from "@openwork/env";

export async function unassignedDraft(seed: Seed) {
  const den = await seed.den({ web: false, org: { name: "Draft Studio" } });
  const app = await seed.desktop({ den, as: "admin", workspace: false });
  return { app };
}
