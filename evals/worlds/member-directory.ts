import type { Seed } from "@openwork/env";

export async function memberDirectory(seed: Seed) {
  const members = Object.fromEntries(Array.from({ length: 51 }, (_, index) =>
    ["person" + index, { name: "Directory Member " + String(index).padStart(2, "0") }]));
  const den = await seed.den({ web: true, org: { name: "Directory Studio", members } });
  const app = await seed.web({
    den, signedInAs: den.admin, startPath: "/dashboard/members", headless: true,
    viewport: { width: 1280, height: 900 },
  });
  return { app };
}
