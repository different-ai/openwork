import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const read = (name) => readFileSync(new URL("../../" + name, import.meta.url), "utf8");
const workflow = (name) => read(`.github/workflows/${name}.yml`);

test("release workflows and their local actions use immutable external action revisions", () => {
  const pending = ["alpha-macos-aarch64", "release-macos-aarch64", "managed-stable-release", "publish-ee-images",
    "publish-opencode-plugin", "production-deploy", "aur-validate", "npm-release-smoke-check", "daytona-eval-image", "ee-update-feed"]
    .map((name) => `.github/workflows/${name}.yml`);
  const seen = new Set();
  for (const file of pending) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, ref] of read(file).matchAll(/^\s*(?:-\s+)?uses:\s*([^\s#]+)/gm)) {
      if (ref.startsWith("./")) {
        const path = ref.slice(2);
        pending.push(path.endsWith(".yml") ? path : path + "/action.yml");
      } else {
        assert.match(ref, /@[a-f\d]{40}$/, file + " uses " + ref);
      }
    }
  }
  assert.ok(seen.has(".github/actions/windows-signing/action.yml"));
  assert.ok(seen.has(".github/actions/setup-tests/action.yml"));
});

test("workflows and local actions do not use retired Node action runtimes", () => {
  const minimumMajor = new Map([
    ["actions/checkout", 5],
    ["actions/cache", 5],
    ["actions/create-github-app-token", 3],
    ["actions/download-artifact", 7],
    ["actions/github-script", 8],
    ["actions/setup-node", 5],
    ["actions/upload-artifact", 6],
    ["aws-actions/configure-aws-credentials", 6],
    ["azure/login", 3],
    ["azure/setup-helm", 5],
    ["docker/build-push-action", 7],
    ["docker/login-action", 4],
    ["docker/metadata-action", 6],
    ["docker/setup-buildx-action", 4],
    ["docker/setup-qemu-action", 4],
    ["github/codeql-action/analyze", 4],
    ["github/codeql-action/init", 4],
    ["github/codeql-action/upload-sarif", 4],
    ["oven-sh/setup-bun", 2],
    ["planetscale/setup-pscale-action", 1],
    ["pnpm/action-setup", 5],
  ]);
  // Deny only known retired commits so Dependabot can update pins freely.
  const retiredShas = new Set([
    "d3f86a106a0bac45b974a628896c90dbdf5c8093",
    "ea165f8d65b6e75b540449e92b4886f43607fa02",
    "49933ea5288caeca8642d1e84afbd3f7d6820020",
    "f4d14e03ff726c06358e5557344e1da148b56cf7",
    "b906affcce14559ad1aafd4ab0e942779e9f58b1",
    "8d2750c68a42422c14e847fe6c8ac0403b4cbd6f",
    "10e90e3645eae34f1e60eeb005ba3a3d33f178e8",
    "c94ce9fb468520275223c153574b00df6fe4bcc9",
    "c299e40c65443455700f0fdfc63efafe5b349051",
    "c7c53464625b32c7a7e944ae62b3e17d2b600130",
    "a03048d87541d1d9fcf2ecf528a4a65ba9bd7838",
    "1a275c3b69536ee54be43f2070a358922e12c8d4",
  ]);
  const files = globSync([".github/workflows/*.{yml,yaml}", ".github/actions/*/action.{yml,yaml}"], {
    cwd: new URL("../../", import.meta.url),
  }).map((file) => file.replaceAll("\\", "/"));
  assert.ok(files.some((file) => file.startsWith(".github/workflows/")), "no workflows scanned");
  assert.ok(files.includes(".github/actions/setup-tests/action.yml"), "setup-tests action was not scanned");

  const violations = [];
  for (const file of files) {
    const content = read(file);
    const runtime = content.match(/^[ \t]*["']?using["']?[ \t]*:[ \t]*["']?(node(?:16|20))["']?(?=[ \t]*(?:#|$))/m);
    if (file.startsWith(".github/actions/") && runtime) violations.push(`${file} declares using: ${runtime[1]}`);
    for (const [, action, ref] of content.matchAll(/^[ \t]*(?:-[ \t]+)?["']?uses["']?[ \t]*:[ \t]*["']?([^@\s"']+)@([^\s#"']+)/gm)) {
      const minimum = minimumMajor.get(action.toLowerCase());
      const major = ref.match(/^v(\d+)(?:\.|$)/i);
      if (retiredShas.has(ref.toLowerCase()) || (major && minimum !== undefined && Number(major[1]) < minimum)) {
        violations.push(`${file} uses ${action}@${ref}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("contributor and alternate-ref workflows cap the runtime cache token", () => {
  for (const name of ["pr-proof", "packaged-smoke", "aur-validate", "freestyle-world-check",
    "contributor-pr", "contributor-pr-test", "contributor-screen"]) {
    const content = workflow(name);
    assert.match(content, /^cache-mode: (read|none)$/m, name);
    assert.doesNotMatch(content, /^\s+cache-mode: write/m, name);
  }
});

test("desktop release stores restore only their channel, architecture and lockfile", () => {
  for (const [name, channel] of [["release-macos-aarch64", "stable"], ["alpha-macos-aarch64", "alpha"]]) {
    const stores = workflow(name).split(/^\s*- name: /m).filter((step) => step.startsWith("Cache pnpm store\n"));
    assert.equal(stores.length, 2);
    for (const store of stores) {
      assert.ok(store.includes("key: " + channel + "-release-${{ runner.os }}-${{ runner.arch }}-pnpm-${{ hashFiles('pnpm-lock.yaml') }}"));
      assert.doesNotMatch(store, /restore-keys:/);
    }
  }
});

test("the update feed lists a chart only after every image it runs is pushed", () => {
  const publish = workflow("publish-ee-images");
  const job = publish.match(/^  update-feed:\n([\s\S]*?)(?=^  [\w-]+:\n)/m)?.[1];
  assert.ok(job, "publish-ee-images.yml has no update-feed job");
  const needs = job.match(/^    needs:\s*\[([^\]]*)\]/m)?.[1].split(",").map((name) => name.trim());
  assert.ok(needs?.includes("helm-chart"), "update-feed must wait for the pushed chart");
  assert.ok(needs?.includes("ee-images"), "update-feed must wait for the chart's images");
  // Every image the chart names is built by ee-images (den-gateway, built by its own job, is not in the
  // chart), so waiting for that job is waiting for all of them.
  const chart = ["packaging/helm/openwork-ee/values.yaml", ...globSync("packaging/helm/openwork-ee/templates/*.{yaml,tpl}")]
    .map((file) => read(file)).join("\n");
  const images = new Set([...chart.matchAll(/repository:\s*ghcr\.io\/different-ai\/(openwork-[\w-]+)/g)].map((m) => m[1]));
  const built = read(".github/scripts/ee-image-inputs.mjs").split("\n");
  for (const image of images) {
    const entry = built.find((line) => line.includes(`image: "${image}"`));
    assert.ok(entry && !entry.includes('target: "client-web"'), `${image} is in the chart but not built by ee-images`);
  }
  assert.ok(images.size >= 5, `the chart names ${images.size} images: ${[...images].join(", ")}`);
});

// Runs publish-helm-chart.sh with a stand-in helm. Each push takes the next outcome: "ok" stores the
// chart, "lost" stores it but reports an error, "untagged" fails like GHCR did for v0.18.82, and
// "other" reports success while the registry serves a different archive.
function publishChart(outcomes) {
  const dir = mkdtempSync(join(tmpdir(), "publish-helm-chart-"));
  try {
    writeFileSync(join(dir, "openwork-ee-1.2.3.tgz"), "the packaged chart");
    writeFileSync(join(dir, "outcomes"), outcomes.map((outcome) => outcome + "\n").join(""));
    writeFileSync(join(dir, "helm"), `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
case "$1" in
  show) printf 'apiVersion: v2\\nappVersion: 9.9.9\\nname: openwork-ee\\nversion: 1.2.3\\n' ;;
  push)
    echo push >> pushes
    case "$(sed -n "$(wc -l < pushes | tr -d ' ')p" outcomes)" in
      ok) cp "$2" stored ;;
      lost) cp "$2" stored; exit 1 ;;
      other) echo "another chart" > stored ;;
      *) echo 'Error: failed to perform "Tag" on destination: not found' >&2; exit 1 ;;
    esac ;;
  pull)
    [ "$2 $3 $4 $5" = "oci://registry.test/charts/openwork-ee --version 1.2.3 --destination" ]
    [ -d "$6" ] && cp stored "$6/openwork-ee-1.2.3.tgz" ;;
esac
`, { mode: 0o755 });
    const run = spawnSync("bash", [
      fileURLToPath(new URL("publish-helm-chart.sh", import.meta.url)), join(dir, "openwork-ee-1.2.3.tgz"), "oci://registry.test/charts",
    ], { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CHART_PUSH_RETRY_SECONDS: "0" } });
    return { status: run.status, pushes: readFileSync(join(dir, "pushes"), "utf8").trim().split("\n").length, stderr: run.stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a chart is published only once the registry serves the packaged archive", () => {
  for (const [outcomes, status, pushes] of [
    [["ok"], 0, 1],
    [["untagged", "ok"], 0, 2],
    [["lost"], 0, 1],
    [["other", "ok"], 0, 2],
    [["untagged", "untagged", "untagged", "untagged", "untagged", "ok"], 1, 5],
  ]) {
    const result = publishChart(outcomes);
    assert.deepEqual({ status: result.status, pushes: result.pushes }, { status, pushes }, `${outcomes.join(", ")}\n${result.stderr}`);
  }
  const step = workflow("publish-ee-images").match(/^      - name: Publish chart\n([\s\S]*?)(?=^      - name: )/m)?.[1];
  assert.match(step ?? "", /bash \.github\/scripts\/publish-helm-chart\.sh "dist\/charts\/openwork-ee-[^\n]+\n\s+echo "pushed=true"/);
});
