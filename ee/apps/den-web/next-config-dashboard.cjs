const fs = require("node:fs");
const path = require("node:path");

function dashboardRelease(env, base = __dirname) {
  const directory = env.OPENWORK_DASHBOARD_RELEASE;
  const approval = env.OPENWORK_DASHBOARD_DIGEST;
  const app = env.OPENWORK_DASHBOARD_APP;
  if (!directory && !approval && !app) return {
    file: "./dashboard-disabled.mjs", organizationId: "", app: "", digest: "",
  };
  if (!directory || !approval || !app) throw new Error("Pin a separate dashboard release, digest and app.");
  const { readRelease } = require("../../../packages/module-host/source/release.mjs");
  const { review, digest, client } = readRelease(path.resolve(directory), approval);
  if (!review.apps.some(item => item.id === app) || !review.organizationId || review.organizationId === "local") {
    throw new Error("Select a reviewed dashboard app for a signed-in organization.");
  }
  const folder = path.join(base, ".reviewed-dashboard");
  fs.mkdirSync(folder, { mode: 0o700, recursive: true });
  if (!fs.lstatSync(folder).isDirectory()) throw new Error("Use a local directory for the dashboard bundle.");
  const file = "./.reviewed-dashboard/" + digest + ".mjs";
  const target = path.join(base, file);
  try { fs.writeFileSync(target, client, { flag: "wx", mode: 0o600 }); }
  catch (error) {
    if (error.code !== "EEXIST" || !fs.lstatSync(target).isFile() || fs.readFileSync(target, "utf8") !== client) {
      throw new Error("The staged dashboard differs from the approved client.");
    }
  }
  return { file, app, digest, organizationId: review.organizationId };
}

module.exports = { dashboardRelease };
