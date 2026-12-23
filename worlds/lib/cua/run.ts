import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { promisify } from "node:util";
import { hold } from "../../../packages/world/src/hold.ts";
import { LEDGER_ENV, readLedger, rewriteLedger, trackResource } from "../../../packages/world/src/ledger.ts";
import { secret, type WorldOutput } from "../../../packages/world/src/outputs.ts";
import { seedsFromEnv } from "../../../packages/world/src/seed.ts";
import { sourcesFromEnv } from "../../../packages/world/src/source.ts";
import { checkParityHeadroom, destination, start, VM_NAME } from "./host.ts";
import { syncSource } from "./source.ts";
import { forward } from "./tunnel.ts";

const allowed = [
  "dev-app-web",
  "preview-app-web",
  "preview-desktop",
  "preview-den",
  "preview-full",
  "acme-web",
  "preview-workbot",
];
const file = (name: string) => readFile(new URL(name, import.meta.url), "utf8");

export function options(name: string, args: string[], env = process.env) {
  if (!allowed.includes(name)) throw new Error(`No Cua placement for ${name}`);
  const [seed, extra] = seedsFromEnv(env);
  const flags = args.includes("--all-features");
  if (extra || seed?.arg) throw new Error("Use a single scenario seed");
  if (flags && (!(name === "preview-full" || name === "preview-den") || !seed || seed.name === "fresh")) {
    throw new Error("--all-features requires preview-den or preview-full with a seeded org, e.g. --seed workspace");
  }
  const parity = args.includes("--chat-parity");
  if (parity && (name !== "preview-full" || seed?.name !== "workspace" || args.filter(arg => arg === "--chat-parity").length !== 1))
    throw new Error("--chat-parity requires preview-full --seed workspace and a single --chat-parity option");
  const pass = args.filter((arg) => arg !== "--all-features" && arg !== "--chat-parity");
  const i = pass.indexOf("--lifetime");
  const minutes = i < 0 ? 120 : Number(pass[i + 1]);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
    throw new Error("Cua lifetime must be 1–1440 minutes");
  const extraArgs = [...pass];
  if (i >= 0) extraArgs.splice(i, 2);
  if (args.filter((arg) => arg === "--all-features").length > 1) throw new Error("Specify --all-features only once");
  if (name === "preview-app-web" && (minutes < 10 || minutes > 1430))
    throw new Error("Web preview lifetime must be 10-1430 minutes");
  const allowedArgs = name === "dev-app-web" ? ["--browser"] : name === "preview-workbot" ? ["--calendar"] : [];
  if (extraArgs.some((arg) => !allowedArgs.includes(arg)))
    throw new Error(`Unsupported ${name} option on Cua. Use --seed and --source before --.`);
  if (i >= 0 && !["preview-full", "preview-den", "preview-desktop", "preview-app-web"].includes(name))
    pass.splice(i, 2);
  return {
    flags,
    ...(parity ? { parity: true } : {}),
    minutes,
    guestArgs: [...(seed ? ["--seed", seed.name] : []), ...(pass.length ? ["--", ...pass] : [])],
  };
}

async function run(args: string[], input = "", capture = false) {
  const child = start(args);
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (data) => {
    if (capture) stdout += data;
  });
  child.stderr.on("data", (data) => {
    stderr = (stderr + data).slice(-1800);
  });
  child.stdin.on("error", () => {});
  const exit = once(child, "close");
  child.stdin.end(input);
  const [code] = await exit;
  if (code !== 0) throw new Error(`Cua ${args[1]} failed (${code}): ${stderr}`);
  return stdout;
}

async function remove(vm: string) {
  if (!VM_NAME.test(vm)) throw new Error("Refusing unrecognized sandbox name");
  await run(["sb", "rm", "--force", `local:${vm}`]);
  const path = process.env[LEDGER_ENV];
  if (path)
    await rewriteLedger(
      path,
      (await readLedger(path)).filter((row) => row.kind !== "cua-vm" || row.id !== vm),
    );
}

async function main() {
  const [name = "", ...args] = process.argv.slice(2);
  const { flags, minutes, guestArgs, parity } = options(name, args);
  const parityArgs = parity ? ["--chat-parity"] : [];
  if (parity) await checkParityHeadroom();
  const dev = name === "dev-app-web";
  const [source] = Object.values(sourcesFromEnv());
  const sha = dev
    ? (await promisify(execFile)("git", ["rev-parse", "HEAD"])).stdout.trim()
    : source?.kind === "sha"
      ? source.sha
      : null;
  if (!sha) throw new Error("No source commit");
  const owner = userInfo()
    .username.toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .slice(0, 20);
  const vm = `${/^[a-z]/.test(owner) ? owner : "dev"}-world-${randomBytes(8).toString("hex")}`;
  const guest = ["sb", "exec", "-i", `local:${vm}`];
  const user = [...guest, "runuser", "-u", "world", "--"];
  const script = async (script: string, ...params: string[]) =>
    run([...user, "bash", "-se", "--", ...params], await file(script));
  await using stack = new AsyncDisposableStack();
  console.log(`Creating Cua microVM ${vm} for ${sha.slice(0, 10)}…`);
  await run([
    "sb",
    "create",
    "ubuntu:24.04",
    "--name",
    vm,
    "--kind",
    "microvm",
    "--runtime",
    "vz",
    "--on",
    "local",
    "--memory",
    "10GB",
    "--cpu",
    "6",
    "--json",
    "--",
    "sleep",
    "infinity",
  ]);
  let retainForDebug = false;
  stack.defer(async () => {
    if (retainForDebug) console.error(`Retained ${vm} for debugging. Run world down with the same stage and host to remove it.`);
    else await remove(vm);
  });
  await trackResource({ kind: "cua-vm", id: vm, match: destination() || "local", label: name });
  retainForDebug = process.env.OPENWORK_CUA_KEEP_ON_FAILURE === "1";
  console.log("Preparing Ubuntu, browser and Node…");
  await run([...guest, "bash", "-se", "--", ...parityArgs], await file("bootstrap.sh"));
  const assets = "/usr/local/share/openwork-novnc";
  await run([...guest, "mkdir", "-p", assets]);
  for (const asset of ["clipboard.js", "clipboard-owner.py", "install-paste.sh"]) {
    await run([...guest, "bash", "-ec", `cat > ${assets}/${asset}`], await file(`../../../.devcontainer/novnc/${asset}`));
  }
  await run([...guest, "bash", `${assets}/install-paste.sh`]);
  console.log("Copying source and building Linux dependencies…");
  await syncSource(vm, sha, dev);
  await script("install.sh", name, ...parityArgs);
  console.log(`Starting ${name} inside the VM…`);
  await script("services.sh", name, ...parityArgs);
  const [seed] = seedsFromEnv();
  if ((name === "preview-full" || name === "preview-den") && seed && seed.name !== "fresh") {
    if (parity) {
      await run([...user, "bash", "-ec", "cd /workspace && set -C && cat worlds/lib/cua/full.mjs > worlds/cua-full.mjs"]);
    } else {
      await run([...user, "bash", "-ec", "cd /workspace && set -C && cat > worlds/cua-full.mjs"], await file("full.mjs"));
    }
    await script("launch.sh", name, "--seeded-den", seed.name, ...(flags ? ["--all-features"] : []), ...parityArgs);
  } else {
    await script("launch.sh", name, ...guestArgs);
  }
  const data: Record<string, string> = JSON.parse(
    await run([...user, "node", "--input-type=module", "-", name], await file("guest.mjs"), true),
  );
  if (parity && (!data.webUrl || !data.features || !data.cdp)) throw new Error("The paired Desktop and Cloud preview did not start.");
  const outputs: Record<string, WorldOutput> = {
    placement: "cua",
    sandboxId: vm,
    sourceSha: sha,
    sourceKind: dev ? "working-tree" : "commit",
  };
  let holding = false;
  const disconnect = () => {
    if (holding) process.kill(process.pid, "SIGTERM");
  };
  const desktop = ["preview-full", "preview-desktop"].includes(name);
  if (desktop) {
    const url = await forward(stack, vm, 6080, "/vnc.html", disconnect);
    outputs.preview = `${url}/vnc.html?autoconnect=1&resize=scale&reconnect=1`;
  }
  for (const [key, value] of Object.entries(data)) {
    if (parity && key === "webUrl") continue;
    if (key === "features" || key === "email") {
      outputs[key] = value;
      continue;
    }
    if (key === "password") {
      outputs.password = secret(value);
      continue;
    }
    const cdp = key === "cdp" || key === "cdpUrl";
    const url = await forward(stack, vm, Number(new URL(value).port), cdp ? "/json/version" : "/", disconnect);
    outputs[key] = cdp ? secret(url) : url;
  }
  const preview = outputs.preview ?? outputs.workbotUrl ?? outputs.webUrl ?? outputs.denWeb;
  if (!preview) throw new Error("Missing preview address");
  outputs.preview = preview;
  outputs.expires = new Date(Date.now() + minutes * 60000).toISOString();
  const expiry = setTimeout(disconnect, minutes * 60000);
  retainForDebug = false;
  holding = true;
  try {
    await hold({ name, outputs });
  } finally {
    holding = false;
    clearTimeout(expiry);
  }
}

if (import.meta.main) await main();
