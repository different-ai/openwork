// Read only the documented outputs from the disposable guest, never its full receipt or logs.
import { readFile } from "node:fs/promises";
const [name] = process.argv.slice(2);
const { outputs, pid } = JSON.parse(await readFile(`/run/world/receipts/${name}.json`, "utf8"));
process.kill(pid, 0);
const result = {};
for (const key of ["webUrl", "denWeb", "denApi", "workbotUrl", "openworkUrl", "cdp"]) {
  if (!outputs[key]) continue;
  const url = new URL(outputs[key]);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(url.hostname) ||
    !url.port ||
    url.username ||
    url.password
  )
    throw new Error(`Expected a guest-local HTTP service for ${key}`);
  result[key] = url.origin;
}
for (const key of ["features", "email", "password"]) if (outputs[key]) result[key] = outputs[key];
console.log(JSON.stringify(result));
