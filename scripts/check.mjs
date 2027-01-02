#!/usr/bin/env node
// The required PR checks that need no packaging, run locally: `pnpm check`.
// The pre-push hook runs it, and CI ("Quick check") runs the same commands, so
// a red check is found here before a push instead of after. api-contract also
// needs local MySQL and is skipped without it; the API Contract workflow runs
// the same lint after a merge to dev.
//
// Usage: node scripts/check.mjs [--list] [name ...]
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkBeforePush, runBounded, withCheckLock, workerLimits } from "./check-resources.mjs";
import { contractDatabaseUnavailable } from "./den-contract-database.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Each check: the command CI runs, and what to do when it is red. Checks whose
 * tests wait on real time are marked `timingSensitive` and run before the rest.
 */
export const CHECKS = [
  {
    name: "typecheck",
    command: ["node", ".github/scripts/typecheck-shipped.mjs", "--all"],
    fix: "Fix the type errors above. Do not silence them with `any`, `as` or @ts-ignore.",
  },
  {
    name: "node-runtime-baseline",
    command: ["node", "--test", "scripts/tests/node-runtime-baseline.test.mjs"],
    fix: "Align Node runtime pins with the release baseline before publishing images and charts.",
  },
  {
    name: "den-skill-presentation",
    command: ["node", "--test", "ee/apps/den-web/synced-skill-presentation.test.mjs"],
    fix: "Keep discovery outcomes, disabled menu entries and skill shortcuts truthful.",
  },
  {
    name: "desktop-packaging-order",
    command: ["node", "--test", "apps/desktop/scripts/electron-build.test.mjs", "apps/desktop/scripts/electron-notarize-dmg.test.mjs"],
    fix: "Build runtime dependencies before staging them and refresh macOS updater metadata after DMG stapling.",
  },
  {
    name: "desktop-electron",
    command: [
      "node",
      "--test",
      "apps/desktop/electron/media-permissions.test.mjs",
      "apps/desktop/electron/application-audio.test.mjs",
      "apps/desktop/electron/floating-view-window.test.mjs",
      "apps/desktop/electron/window-in-view.test.mjs",
      "apps/desktop/electron/context-menu.test.mjs",
      "apps/desktop/electron/client-certificates.test.mjs",
      "apps/desktop/electron/desktop-analytics.test.mjs",
      "apps/desktop/electron/computer-diagnostics.test.mjs",
      "apps/desktop/electron/open-with-discovery.test.mjs",
      "apps/desktop/electron/open-with-app-icons.test.mjs",
      "apps/desktop/electron/finite-http-fetch.test.mjs",
      "apps/desktop/electron/sidecar-orphan-cleanup.test.mjs",
      "scripts/release/rollback.test.mjs",
      "scripts/release/verify-macos-dmg.test.mjs",
      "scripts/release/verify-macos-manifest-min-os.test.mjs",
    ],
    timingSensitive: true,
    fix: "Fix the Electron main-process regression above (Open With discovery, icons, or fetch transport), or repair the failing macOS installer/manifest check.",
  },
  {
    name: "desktop-session-runner",
    command: ["pnpm", "--dir", "apps/desktop", "test:session-runner"],
    timingSensitive: true,
    fix: "Stop retired commands from reading native history or rewriting the journal; keep explicit transcript reads intact.",
  },
  {
    name: "den-http-keepalive",
    command: ["pnpm", "--dir", "ee/apps/den-api", "exec", "tsx", "--test", "test/http-server.test.ts"],
    fix: "Keep Den's HTTP keep-alive longer than the managed AWS load balancer idle timeout.",
  },
  {
    name: "den-env-parity",
    command: ["pnpm", "--filter", "@openwork-ee/den-api", "test:env"],
    fix: "Review changed installation settings. Only regenerate fixtures with env:parity:write for intentional changes.",
  },
  {
    name: "agent-rules",
    command: ["pnpm", "--dir", "packages/agent-rules", "test"],
    fix: "Keep shared rules free of computer imports, and say in plugin-parity.ts what Cloud does with every Desktop plugin.",
  },
  {
    name: "cloud-agent-rules",
    command: ["pnpm", "--filter", "@openwork-ee/den-api", "test:cloud-agent-rules"],
    fix: "Give every agent tool a Cloud policy and keep the tool definitions served to Cloud chats provider-safe.",
  },
  {
    name: "den-remote-session-report",
    command: ["pnpm", "--filter", "@openwork-ee/den-api", "test:remote-session-report"],
    fix: "Classify report replays, stale progress and retirement without exposing another runner's command state.",
  },
  {
    name: "desktop-fetch-renderer",
    command: ["pnpm", "--dir", "apps/app", "exec", "bun", "test", "--isolate", "tests/desktop-fetch-binary.test.ts", "tests/opencode-archive-transport.test.ts"],
    fix: "Preserve binary bodies, request headers, and cancellation across the Electron fetch bridge.",
  },
  {
    name: "transcript-message-merge",
    command: ["pnpm", "--dir", "apps/app", "exec", "bun", "test", "--isolate", "tests/message-merge.test.ts"],
    fix: "Preserve transcript order and reference identity without unbounded merge scans.",
  },
  {
    name: "file-action-parity",
    timingSensitive: true,
    command: ["pnpm", "--dir", "apps/app", "exec", "bun", "test", "--isolate", "tests/file-action-parity.test.ts", "tests/file-action-surfaces.test.tsx", "tests/chat-file-context.test.tsx", "tests/chat-file-native-resolution.test.ts", "tests/browser-bounds-sync.test.ts"],
    fix: "Restore file menu policy and runtime parity, or fix native browser occlusion for overlapping menus.",
  },
  {
    name: "computer-picker-logic",
    command: ["pnpm", "--dir", "packages/computers", "test"],
    fix: "Restore computer ordering and the 3-day cutoff. Keep inactive computers selectable and distinguish computers with the same name.",
  },
  {
    name: "computer-picker-renderer",
    command: ["pnpm", "--dir", "apps/app", "exec", "bun", "test", "--isolate", "tests/computer-picker-model.test.ts", "tests/computer-picker.test.tsx", "tests/use-session-computer.test.tsx", "tests/composer-computer-mentions.test.ts", "tests/composer-mention-suggestions.test.ts", "tests/remote-follow-up-computer.test.tsx", "tests/openwork-server-session-computer.test.ts", "tests/new-task-computer-handoff.test.ts", "tests/session-header-origin.test.tsx", "tests/session-computer-header.test.tsx", "tests/computer-picker-reported-state.test.tsx", "tests/computer-access.test.tsx", "tests/computer-setup-dialog.test.tsx"],
    fix: "Fix the picker rows, displayed states, chat targeting or @ menu selection.",
  },
  {
    name: "email-transports",
    command: ["pnpm", "--dir", "packages/email", "test"],
    fix: "Keep EMAIL_URL parsing, STARTTLS enforcement and the Amazon SES send and readiness check working, and keep the legacy SMTP_* settings mapping to the same nodemailer options.",
  },
  {
    name: "media-catalog",
    command: ["node", "--test", "ee/apps/gateway/test/media-catalog.test.mjs"],
    fix: "Check new recording modalities against the supported provider transports and formats.",
  },
  {
    name: "computer-picker-contract",
    command: ["node", "--test", "packages/types/test/computer-picker.test.ts"],
    fix: "Keep computer picker requests and responses valid on both the client and server.",
  },
  {
    name: "desktop-window-in-view",
    command: ["pnpm", "--dir", "apps/app", "exec", "bun", "test", "--isolate", "tests/window-in-view.test.tsx"],
    fix: "Keep routine polling paused while the desktop window is minimized, hidden, covered or locked, and refresh once when it returns.",
  },
  {
    name: "desktop-update-policy-contract",
    command: ["node", "--test", "packages/types/test/desktop-update-policy.test.ts"],
    fix: "Keep desktop policy normalization compatible with older Den responses and reject unknown modes.",
  },
  {
    name: "browser-phone-passkeys",
    command: ["node", "--test", "apps/desktop/test/browser-phone-passkeys.test.mjs"],
    fix: "Show a phone passkey code only over the tab that asked, never after its request ended, and never put it in an address.",
  },
  {
    name: "desktop-updater",
    command: ["pnpm", "--dir", "apps/desktop", "test:updater"],
    fix: "Restore desktop updater enforcement for managed policy, activation grace and native update boundaries.",
  },
  {
    name: "desktop-update-cache",
    command: ["pnpm", "--dir", "apps/server", "exec", "tsx", "--conditions=development", "--test", "test/desktop-update-mode-cache.test.ts"],
    fix: "Restore authenticated policy refresh and offline fallback behavior across session and organization changes.",
  },
  {
    name: "desktop-updater-renderer",
    command: ["pnpm", "--dir", "apps/app", "exec", "bun", "test", "--isolate", "tests/electron-updater-managed.test.tsx", "tests/electron-updater-check-now.test.ts", "tests/electron-updater-install-policy.test.ts"],
    fix: "Restore the renderer's managed and pending states, update checks, and restart controls.",
  },
  {
    name: "product-analytics",
    command: ["pnpm", "--dir", "apps/server", "exec", "tsx", "--test", "../../packages/product-analytics/src/analytics-task-turns.test.ts"],
    fix: "Fix the task-turn or tool-outcome analytics regression; never send tool arguments, output or private tool names.",
  },
  {
    name: "demo-desktops-types",
    command: ["pnpm", "exec", "tsc", "-p", "scripts/demo/tsconfig.json"],
    fix: "Fix the demo launcher type errors; do not silence or cast them away.",
  },
  {
    name: "demo-desktops",
    command: ["node", "--test", "scripts/demo/launch.test.ts"],
    fix: "Fix the offline demo snapshot, privacy, lifetime or cleanup regression; never bypass the allowlist.",
  },
  {
    name: "browser-secrets",
    command: ["node", "--conditions=development", "--test", "packages/computer-use/browser-secrets.test.mjs", "packages/computer-use/site-login-seal.test.mjs", "packages/computer-use/browser-task-secrets.test.mjs", "packages/computer-use/browser-secrets.review.test.mjs", "packages/computer-use/computer-control-secret-approval.test.mjs", "packages/computer-use/value-command.test.mjs", "packages/computer-use/browser-task-values.test.mjs", "packages/computer-use/value-use.test.mjs", "packages/computer-use/private-value-use.test.mjs", "packages/computer-use/computer-control-value-approval.test.mjs", "apps/desktop/electron/session-runner-computer-requests.test.mjs", "apps/desktop/test/ui-control-private-redact.test.mjs", "apps/desktop/electron/private-values.test.mjs", "apps/desktop/electron/private-value-standing.test.mjs", "apps/desktop/electron/private-value-layers.test.mjs", "packages/types/test/private-value-layers.test.ts"],
    fix: "Fix the secret isolation, approval or redaction regression above before enabling browser secret handles or private values.",
  },
  {
    name: "computer-focus-recovery",
    command: ["pnpm", "--dir", "apps/server", "exec", "tsx", "--conditions=development", "--test", "test/computer-focus-recovery.test.ts"],
    fix: "Keep desktop focus recovery bounded and preserve interrupted-input safety in real tool descriptions and results.",
  },
  {
    name: "computer-local-diagnostics",
    command: ["node", "--conditions=development", "--test", "apps/desktop/electron/computer-local-diagnostics.test.mjs"],
    fix: "Fix the computer-use log regression above; never let a helper line that is not a declared event reach the file.",
  },
  {
    name: "node-source-imports",
    command: ["node", "scripts/check-node-source-imports.mjs"],
    fix: "Den API and the Gateway load this source in plain Node: import what Node can resolve, as the message says.",
  },
  {
    name: "enterprise-docs-parity",
    command: ["node", "scripts/check-enterprise-docs-parity.mjs"],
    fix: "Update Enterprise deployment docs to match the actual bootstrap paths, fields and activation flow.",
  },
  {
    name: "outbound-access",
    command: ["node", "scripts/check-outbound-access.mjs"],
    fix: "Declare the new outbound host in docs/enterprise/outbound-access.json, or remove the call.",
  },
  {
    name: "features",
    command: ["pnpm", "features:check"],
    needs: "helm",
    fix: "Run `pnpm features:sync` and commit what it writes.",
  },
  {
    name: "i18n",
    command: ["node", "scripts/i18n-audit.mjs", "--ci"],
    fix: "Add the missing key to apps/app/src/i18n/locales/en.ts, or remove the unused one.",
  },
  {
    name: "module-broker",
    command: ["pnpm", "--dir", "apps/server", "exec", "node", "--conditions=development", "--import", "tsx", "--test", "test/module-boundaries.test.ts", "test/module-dev-gateway.test.ts", "test/module-dev-mcp.test.ts", "test/module-tool-mcp.test.ts", "test/module-tool-delegated.test.mjs", "test/module-service-retry.test.ts", "test/ui-control-surfaces.test.ts"],
    fix: "Check module broker grants, receipt replay and selected UI surfaces in the local server.",
  },
  {
    name: "module-account",
    command: ["node", "--test", "--test-concurrency=2", "packages/module-host/test/dev-gateway.test.mjs", "packages/module-host/test/dev-preview.test.mjs", "packages/module-host/test/delegated-tools.test.mjs"],
    fix: "Check current account preview, membership, native chat relay and reviewed source reload.",
  },
  {
    name: "module-inventory",
    command: ["pnpm", "--dir", "ee/apps/den-api", "exec", "node", "--conditions=development", "--experimental-test-module-mocks", "--import", "tsx", "--test", "test/provider-inventory-list.test.ts"],
    fix: "Check that reading usable models with provision disabled does not provision providers.",
  },
  {
    name: "module-functions",
    command: ["node", "--test", "--test-concurrency=2", "packages/module-host/test/boundary.test.mjs", "packages/module-host/test/signatures.test.mjs", "packages/module-host/test/source.test.mjs", "packages/module-host/test/wire.test.mjs", "packages/module-host/test/rpc-client.test.mjs", "packages/module-host/test/rpc-install.test.mjs", "packages/module-host/test/rpc-resources.test.mjs", "examples/modules/composition/test/functions.test.mjs"],
    fix: "Check the compiled server functions, argument and result validation, approvals, app lifetimes and scoped services.",
  },
  {
    name: "ui-examples",
    command: ["node", "scripts/check-ui-examples.mjs"],
    fix: "Align the typed author examples with the supported public UI contract. Run pnpm ui:examples.",
  },
  {
    name: "ui-composition",
    command: ["node", "scripts/check-ui-composition.mjs"],
    fix: "Give each new product decision a typed path or a reviewed host-only reason. Run pnpm ui:generate, then pnpm ui:check --prune.",
  },
  {
    name: "app-structure",
    command: ["node", "scripts/check-app-structure.mjs"],
    fix: "Move the code to the folder the message names. Do not add the violation to the baseline.",
  },
  {
    name: "package-names",
    command: ["node", "scripts/check-package-names.mjs"],
    fix: "Name the package @openwork/<folder> (@openwork-ee/<folder> under ee/), family first, as the message says.",
  },
  {
    name: "code-habits",
    command: ["node", "scripts/check-code-habits.mjs"],
    fix: "Remove the comment, effect, any, cast, non-null assertion, suppression or console.log as the message says. Do not add it to the baseline.",
  },
  {
    name: "prose-habits",
    command: ["node", "scripts/check-prose-habits.mjs"],
    fix: "Rewrite the flagged markdown line as the message says. Code blocks and inline code are not checked.",
  },
  {
    name: "api-contract",
    command: ["node", "scripts/check-api-contract.mjs"],
    unavailable: () => contractDatabaseUnavailable(),
    fix: "Fix the new API lint findings above (docs/api-style.md), or document a deliberate exception in .spectral.yaml overrides. Never raise the baseline.",
  },
  {
    name: "spec-lint",
    command: ["pnpm", "--dir", "evals", "lint:specs"],
    requires: "evals/node_modules",
    fix: "Follow the rule named above; `write-a-spec` explains the spec layers.",
  },
  {
    name: "isolated-release",
    command: ["node", "--test", "scripts/release/isolated/identity.test.mjs", "scripts/release/isolated/desktop-ordering.test.mjs", "scripts/release/isolated/manifest.test.mjs", "scripts/release/isolated/triggers.test.mjs", "scripts/release/isolated/migrations.test.mjs", "scripts/release/isolated/selfhost.test.mjs", "scripts/release/isolated/store.test.mjs", "scripts/release/isolated/lane.test.mjs", "scripts/release/isolated/cli.test.mjs"],
    needs: "helm",
    fix: "Keep isolated releases invisible to stable: restore the version order, manifest, ref trigger, migration history or chart image tag rule the failing test names.",
  },
  {
    name: "repository-policy",
    command: ["node", "--test", "scripts/check.test.mjs"],
    fix: "Remove tracked generated contracts or competing lockfiles, and pin packageManager to an exact pnpm version.",
  },
];

function onPath(binary) {
  return spawnSync(process.platform === "win32" ? "where" : "which", [binary], { stdio: "ignore" }).status === 0;
}

/** Why a check cannot run here, or null when it can. */
export function skipReason(check, { root = ROOT, has = onPath } = {}) {
  if (check.needs && !has(check.needs)) return `${check.needs} is not installed`;
  if (check.requires && !existsSync(resolve(root, check.requires))) return `${check.requires} is missing`;
  return null;
}

export function selectChecks(names, checks = CHECKS) {
  if (!names.length) return checks;
  const unknown = names.filter((name) => !checks.some((check) => check.name === name));
  if (unknown.length) throw new Error(`Unknown check: ${unknown.join(", ")}. Known: ${checks.map((check) => check.name).join(", ")}.`);
  return checks.filter((check) => names.includes(check.name));
}

function run(check) {
  return new Promise((done) => {
    const started = performance.now();
    const [command, ...args] = check.command;
    const testIndex = args.indexOf("--test");
    const node = command === "node" || (command === "pnpm" && args.includes("node"));
    if (node && testIndex >= 0 && !args.some(arg => arg.startsWith("--test-concurrency"))) {
      args.splice(testIndex + 1, 0, "--test-concurrency=2");
    }
    const child = spawn(command, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("error", (error) => done({ check, code: 1, output: String(error), seconds: 0 }));
    child.on("close", (code) => done({ check, code, output, seconds: (performance.now() - started) / 1000 }));
  });
}

/** Runs the timing-sensitive checks first, so the load of the others cannot fail them. */
export async function runChecks(checks, start = run, limit = workerLimits().checks) {
  const first = await runBounded(checks.filter(check => check.timingSensitive), limit, start);
  const rest = await runBounded(checks.filter(check => !check.timingSensitive), limit, start);
  return [...first, ...rest];
}

async function main(argv) {
  if (argv.includes("--list")) {
    for (const check of CHECKS) console.log(`${check.name.padEnd(20)} ${check.command.join(" ")}`);
    return 0;
  }
  if (!existsSync(resolve(ROOT, "node_modules"))) {
    console.error("Dependencies are not installed. Run `pnpm install`, then `pnpm check`.");
    return 1;
  }
  const selected = selectChecks(argv.filter((arg) => !arg.startsWith("--")));
  const refs = argv.includes("--pre-push") ? readFileSync(0, "utf8") : undefined;
  const full = selected.length === CHECKS.length;
  if (!full && !selected.some(check => check.name === "typecheck")) return runSelected(selected);
  return withCheckLock("check", () => runSelected(selected, full, refs));
}

async function runSelected(selected, full = false, refs) {
  const runnable = [];
  for (const check of selected) {
    const reason = skipReason(check) ?? (check.unavailable ? await check.unavailable() : null);
    if (reason) console.log(`skip ${check.name}: ${reason}; CI still runs it.`);
    else runnable.push(check);
  }
  const run = () => report(runnable);
  return full ? checkBeforePush(ROOT, runnable.map(check => check.name), refs, run) : run();
}

async function report(runnable) {
  const results = await runChecks(runnable);
  const failed = results.filter((result) => result.code !== 0);
  for (const result of results) console.log(`${result.code === 0 ? "ok  " : "FAIL"} ${result.seconds.toFixed(1).padStart(5)}s ${result.check.name}`);
  for (const result of failed) {
    console.error(`\n--- ${result.check.name}: ${result.check.command.join(" ")}\n${result.output.trim()}\n\nFix: ${result.check.fix}`);
  }
  if (failed.length) console.error(`\n${failed.length} check(s) failed. Rerun one with \`pnpm check ${failed[0].check.name}\`.`);
  return failed.length ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exit(await main(process.argv.slice(2)));
}
