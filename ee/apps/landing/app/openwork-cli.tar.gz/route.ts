import { join } from "node:path";
import { buildPublicCli } from "../../lib/public-cli";

export const dynamic = "force-static";

export async function GET() {
  const cliRoot = join(process.cwd(), "..", "..", "..", "packages", "cli");
  const archive = await buildPublicCli(cliRoot);
  return new Response(new Uint8Array(archive), {
    headers: {
      "content-type": "application/gzip",
      "cache-control": "public, max-age=300, stale-while-revalidate=3600",
    },
  });
}
