import { join } from "node:path";
import { buildCliTarGz } from "../../../../../packages/cli/scripts/pack-cli";

export const dynamic = "force-static";

export function GET() {
  const cliRoot = join(process.cwd(), "..", "..", "..", "packages", "cli");
  const archive = buildCliTarGz(cliRoot);
  return new Response(new Uint8Array(archive), {
    headers: {
      "content-type": "application/gzip",
      "cache-control": "public, max-age=300, stale-while-revalidate=3600",
    },
  });
}
