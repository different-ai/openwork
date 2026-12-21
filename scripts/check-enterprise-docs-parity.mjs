import { readdirSync, readFileSync } from "node:fs";
import { desktopBootstrapPath, legacyDesktopBootstrapPath } from "../packages/paths/index.mjs";

const docs = new URL("../packages/docs/", import.meta.url);
const deployment = new URL("start-here/enterprise-desktop-deployment.mdx", docs);
const document = readFileSync(deployment, "utf8");
const types = readFileSync(new URL("../packages/types/src/desktop-ipc.ts", import.meta.url), "utf8");
const store = readFileSync(new URL("../apps/desktop/electron/workspace-store.mjs", import.meta.url), "utf8");
const issues = [];

const linux = { platform: "linux", env: {}, homeDir: "/fixture/home" };
const windows = { platform: "win32", env: {}, homeDir: "C:\\fixture\\home" };
const paths = [
  desktopBootstrapPath({ ...linux, env: { XDG_CONFIG_HOME: "/fixture/xdg" } }).replace("/fixture/xdg", "$XDG_CONFIG_HOME"),
  desktopBootstrapPath({ ...linux, platform: "darwin" }).replace(linux.homeDir, "~"),
  desktopBootstrapPath({ ...windows, env: { LOCALAPPDATA: "C:\\fixture\\appdata" } }).replace("C:\\fixture\\appdata", "%LOCALAPPDATA%"),
  desktopBootstrapPath({ ...windows, env: { XDG_CONFIG_HOME: "C:\\fixture\\xdg" } }).replace("C:\\fixture\\xdg", "%XDG_CONFIG_HOME%"),
  legacyDesktopBootstrapPath(linux).replace(linux.homeDir, "~"),
];
for (const path of new Set(paths)) {
  if (!document.includes(`\`${path}\``)) issues.push(`Deployment guide is missing bootstrap path: ${path}`);
}

const bootstrapSection = document.split("## Optional MDM push:")[1]?.split("\n## ")[0] ?? "";
const configType = types.match(/^export type DesktopBootstrapConfig = \{([\s\S]*?)^\};/m)?.[1] ?? "";
const keys = new Map();
for (const [, fields, required] of bootstrapSection.matchAll(/^\| ((?:`\w+`)(?:, `\w+`)*) \| (Yes|No|Recommended) \|/gm)) {
  for (const [, field] of fields.matchAll(/`(\w+)`/g)) keys.set(field, required);
}
for (const field of ["baseUrl", "apiBaseUrl", "requireSignin", "requireActivation", "brandAppName", "brandLogoUrl", "brandIconUrl", "writtenAt"]) {
  if (!keys.has(field)) issues.push(`Deployment guide is missing bootstrap field: ${field}`);
}
const sample = bootstrapSection.match(/```json\n([\s\S]+?)\n```/)?.[1];
try {
  for (const field of Object.keys(JSON.parse(sample ?? "null"))) {
    if (!keys.has(field)) issues.push(`Bootstrap example uses a field missing from its table: ${field}`);
  }
} catch {
  issues.push("Deployment guide must include a valid bootstrap JSON example.");
}
for (const [field, required] of keys) {
  if (!/^\w+$/.test(field) || !new RegExp(`^  ${field}\\??:`, "m").test(configType) || !store.includes(`input?.${field}`)) {
    issues.push(`Documented bootstrap field is not recognized by the type and store: ${field}`);
  }
  if ((required === "Yes") !== (field === "baseUrl")) issues.push(`Only baseUrl is required in a provisioned bootstrap file: ${field}`);
}

const retired = /Application Support\/com\.differentai\.openwork\/desktop-bootstrap\.json|signed activation claim|verified Connect handoff|fresh Connect handoff|accept a connect link|standard public installer/i;
function scanDocs(directory, parent = "") {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = `${parent}${entry.name}`;
    if (entry.isDirectory() && entry.name !== "node_modules") {
      scanDocs(new URL(`${entry.name}/`, directory), `${path}/`);
    } else if (entry.isFile() && /\.mdx?$/i.test(entry.name)) {
      const found = readFileSync(new URL(entry.name, directory), "utf8").match(retired);
      if (found) issues.push(`${path} contains a retired deployment reference: ${found[0]}`);
    }
  }
}
scanDocs(docs);

if (issues.length) {
  console.error(issues.join("\n"));
  process.exitCode = 1;
} else {
  process.stdout.write("Enterprise deployment docs parity: passed.\n");
}
