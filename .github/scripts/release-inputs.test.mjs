import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name) => readFileSync(new URL("../../" + name, import.meta.url), "utf8");
const workflow = (name) => read(`.github/workflows/${name}.yml`);

test("release workflows and their local actions use immutable external action revisions", () => {
  const pending = ["alpha-macos-aarch64", "release-macos-aarch64", "managed-stable-release", "publish-ee-images",
    "publish-opencode-plugin", "production-deploy", "aur-validate", "npm-release-smoke-check", "daytona-eval-image"]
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

test("workflows and local actions do not use retired Node 20 action revisions", () => {
  const retired = new Map([
    ["actions/checkout", ["v4"]],
    ["actions/download-artifact", ["v4", "d3f86a106a0bac45b974a628896c90dbdf5c8093"]],
    ["actions/upload-artifact", ["v4", "ea165f8d65b6e75b540449e92b4886f43607fa02"]],
    ["actions/setup-node", ["v4", "49933ea5288caeca8642d1e84afbd3f7d6820020"]],
    ["oven-sh/setup-bun", ["v1", "f4d14e03ff726c06358e5557344e1da148b56cf7"]],
    ["pnpm/action-setup", ["v4", "b906affcce14559ad1aafd4ab0e942779e9f58b1"]],
    ["docker/setup-buildx-action", ["v3", "8d2750c68a42422c14e847fe6c8ac0403b4cbd6f"]],
    ["docker/build-push-action", ["v6", "10e90e3645eae34f1e60eeb005ba3a3d33f178e8"]],
    ["docker/login-action", ["v3", "c94ce9fb468520275223c153574b00df6fe4bcc9"]],
    ["docker/metadata-action", ["v5", "c299e40c65443455700f0fdfc63efafe5b349051"]],
    ["docker/setup-qemu-action", ["v3", "c7c53464625b32c7a7e944ae62b3e17d2b600130"]],
    ["aws-actions/configure-aws-credentials", ["v5", "a03048d87541d1d9fcf2ecf528a4a65ba9bd7838"]],
    ["azure/setup-helm", ["v4", "1a275c3b69536ee54be43f2070a358922e12c8d4"]],
  ]);
  const files = globSync([".github/workflows/*.yml", ".github/actions/**/action.yml"], {
    cwd: new URL("../../", import.meta.url),
  });
  const violations = [];
  for (const file of files) {
    for (const [, action, ref] of read(file).matchAll(/^\s*(?:-\s+)?uses:\s*["']?([^@\s"']+)@([^\s#"']+)/gm)) {
      if (retired.get(action)?.includes(ref)) violations.push(`${file} uses ${action}@${ref}`);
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
