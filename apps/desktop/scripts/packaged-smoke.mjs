import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, appendFileSync, constants, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describeEngineFindings, diagnoseEngine } from "./engine-diagnosis.mjs";
import { runCommand } from "./packaged-smoke-runner.mjs";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
if (process.platform !== "linux") throw new Error("The fast packaged smoke gate currently targets Linux.");
const { values } = parseArgs({ options: {
  flavor: { type: "string" },
  journey: { type: "string" },
  "artifact-only": { type: "boolean" },
  "server-built": { type: "boolean" },
} });
const flavors = {
  public: { config: "electron-builder.yml", binary: "openwork", journey: "app-smoke" },
  enterprise: { config: "electron-builder.enterprise.yml", binary: "openwork-enterprise", journey: "enterprise-first-launch-activation" },
};
const flavor = values.flavor ?? (values.journey === flavors.enterprise.journey ? "enterprise" : "public");
if (flavor !== "public" && flavor !== "enterprise") throw new Error(`Unsupported packaged smoke flavor: ${flavor}`);
const target = flavors[flavor];
if (values.journey && values.journey !== target.journey) throw new Error(`The ${flavor} smoke check runs ${target.journey}, not ${values.journey}.`);
const output = resolve(process.env.OPENWORK_PACKAGED_SMOKE_DIR || join(tmpdir(), `openwork-packaged-smoke-${flavor}-${process.pid}`));
mkdirSync(output, { recursive: true });
const report = { commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim(), flavor, journey: target.journey, phases: [], passed: false };
const started = performance.now();

function run(name, command, args, timeout, extraEnv = {}, cwd = repo) {
  const phaseStarted = performance.now();
  const result = spawnSync(command, args, {
    cwd, stdio: "inherit", timeout,
    env: { ...process.env, ...extraEnv },
  });
  const phase = { name, milliseconds: Math.round(performance.now() - phaseStarted), exitCode: result.status };
  report.phases.push(phase);
  console.log(`[packaged-smoke] ${JSON.stringify(phase)}`);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${name} failed (${result.signal || result.status})`);
}

function packageDesktop() {
  run("package", "pnpm", ["--dir", "apps/desktop", "exec", "electron-builder",
    "--config", target.config, "--linux", "--dir", "--publish", "never",
    `--config.directories.output=${output}`], 120_000,
  { CSC_IDENTITY_AUTO_DISCOVERY: "false" });
}

async function bootPackagedDesktop(name, binary, timeout, proxy = false) {
  const phaseStarted = performance.now();
  const result = await runCommand("xvfb-run", ["-a", "pnpm", "evals:e2e", target.journey, "--local"], {
    cwd: repo, stdio: "inherit", timeout,
    env: {
      ...process.env,
      OPENWORK_EVAL_ELECTRON_BINARY: binary,
      OPENWORK_EVAL_DEN_PROXY: proxy ? "1" : "",
      OPENWORK_EVAL_ENTERPRISE_ACTIVATION_SMOKE: flavor === "enterprise" ? "1" : "",
      ...(flavor === "enterprise" ? { OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM: "1" } : {}),
      OPENWORK_EVAL_ELECTRON_RESOURCES_PREPARED: "1",
      OPENWORK_EVAL_ENGINE: "v1",
      OPENWORK_EVAL_SURFACES_DIR: join(output, "profiles", name),
      // Profiles are removed when a journey ends; keep each main-process log
      // outside them so CI can upload it.
      OPENWORK_EVAL_SURFACE_LOGS_DIR: join(output, "logs", name),
      ELECTRON_RUN_AS_NODE: "",
      NODE_PATH: "", NODE_OPTIONS: "",
    },
  });
  const phase = { name, milliseconds: Math.round(performance.now() - phaseStarted), exitCode: result.status, timedOut: result.timedOut };
  report.phases.push(phase);
  console.log(`[packaged-smoke] ${JSON.stringify(phase)}`);
  if (result.status !== 0 || result.timedOut) throw new Error(`${name} failed (${result.timedOut ? "timeout" : result.signal || result.status})`);
}

try {
  if (!values["artifact-only"]) {
    run("prepare", process.execPath, ["apps/desktop/scripts/electron-build.mjs",
      ...(values["server-built"] ? ["--server-built"] : [])], 240_000);
    packageDesktop();
  }
  const unpacked = join(output, process.arch === "arm64" ? "linux-arm64-unpacked" : "linux-unpacked");
  const binary = join(unpacked, target.binary);
  const resources = join(unpacked, "resources");
  const archive = join(resources, "app.asar");
  if (!existsSync(archive)) throw new Error(`Missing packaged archive: ${archive}`);
  accessSync(binary, constants.X_OK);
  const sidecar = join(resources, "sidecars/opencode");
  accessSync(sidecar, constants.X_OK);
  run("sidecar", sidecar, ["--version"], 10_000, {}, output);
  const embedded = pathToFileURL(join(archive, "server/dist/embedded.js")).href;
  run("server-import", binary, ["--input-type=module", "-e",
    `const server = await import(${JSON.stringify(embedded)}); if (typeof server.startEmbeddedServer !== "function") throw new Error("Missing embedded server export");`],
  15_000, { ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "", NODE_OPTIONS: "" }, output);
  run("engine-cold-start", binary, ["--test", join(repo, "apps/desktop/test/engine-cold-start.test.mjs")],
    45_000, {
      ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "", NODE_OPTIONS: "",
      OPENWORK_TEST_EMBEDDED_MODULE_URL: embedded,
      OPENWORK_TEST_ENGINE_BIN: sidecar,
    }, output);
  await bootPackagedDesktop("desktop-boot", binary, 135_000);
  if (flavor === "enterprise") await bootPackagedDesktop("proxy-boot", binary, 135_000, true);
  report.passed = true;
} finally {
  report.totalMilliseconds = Math.round(performance.now() - started);
  // A journey that fails because the AI engine never answered otherwise reports
  // only a later browser timeout. Say so first, with the engine's own errors.
  const engine = report.passed ? "" : describeEngineFindings(diagnoseEngine(join(output, "logs")));
  if (engine) {
    report.engineNeverAnswered = true;
    console.error(`\n[packaged-smoke] ${engine}\n`);
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=AI engine did not answer::${engine.split("\n")[0]}`);
  }
  writeFileSync(join(output, "timing.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### Packaged desktop smoke\n\n${report.passed ? "Passed" : "Failed"}; ${Math.round(report.totalMilliseconds / 1000)} seconds after dependency setup${values["server-built"] ? " and server compilation" : ""}. Target: under 120 seconds on a warm runner.\n\n${engine ? `**The app's AI engine (OpenCode) did not answer.**\n\n\`\`\`\n${engine}\n\`\`\`\n\n` : ""}| Phase | Seconds |\n| --- | ---: |\n${report.phases.map(p => `| ${p.name} | ${(p.milliseconds / 1000).toFixed(1)} |`).join("\n")}\n`);
  }
}
