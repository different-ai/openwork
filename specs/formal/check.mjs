import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const specs = readdirSync(root, { recursive: true })
  .filter((path) => path.endsWith(".tla"))
  .sort();

if (specs.length === 0) {
  console.error("No TLA+ specs found.");
  process.exit(1);
}

for (const spec of specs) {
  console.log(`Checking ${spec}`);
  const result = spawnSync("pnpm", ["dlx", "everystate@0.4.1", join(root, spec)], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
