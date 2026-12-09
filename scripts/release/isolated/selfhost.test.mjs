import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  helmValuesOverlay,
  imagePins,
  renderedImages,
  verifyDeployedDigests,
  verifyRenderedImages,
} from "./selfhost.mjs";

const chart = "packaging/helm/openwork-ee";
const version = "0.18.77-iso.2";
const sourceSha = "a".repeat(40);
const names = [
  "openwork-den-web",
  "openwork-workbot",
  "openwork-den-api",
  "openwork-inference",
  "openwork-den-gateway",
  "openwork-headless-runner",
];
const repositoryFor = (name) => `ghcr.io/different-ai/${name}`;
const manifest = {
  version,
  sourceSha,
  components: [
    ...names.map((name, index) => ({
      id: `image/${name}`,
      version,
      sourceSha,
      digest: `sha256:${String(index + 1).repeat(64)}`,
      repository: repositoryFor(name),
    })),
    {
      id: "chart/openwork-ee",
      version,
      sourceSha,
      digest: `sha256:${"f".repeat(64)}`,
      repository: repositoryFor("charts/openwork-ee"),
    },
  ],
};

// Same value set as image-tag-and-migration-hook.sh.
const legacyInference = ["--set", "inference.enabled=true"];
// Gateway setup from gateway.sh plus the runner and Workbot settings from companions.md.
const companions = [
  "--set", "gateway.enabled=true",
  "--set", "config.internal.gatewayProxyBaseUrl=http://openwork-ee-inference:8791",
  "--set", "config.public.gatewayPublicBaseUrl=https://gateway.example.com",
  "--set", "secret.create=false",
  "--set", "secret.existingSecret=gateway-test",
  "--set", "headlessRunner.enabled=true",
  "--set", "headlessRunner.model.protocol=openai-responses",
  "--set", `headlessRunner.model.alias=gwm_${Array(3).fill("0".repeat(26)).join("_")}`,
  "--set", "headlessRunner.secret.existingSecret=runner-runtime",
  "--set", "headlessRunner.persistence.enabled=true",
  "--set", "workbot.enabled=true",
  "--set", "workbot.publicUrl=https://chat.example.com",
  "--set", "workbot.secret.existingSecret=workbot-runtime",
];
const coreNames = ["openwork-den-api", "openwork-den-web"];
const inferenceNames = [...coreNames, "openwork-inference"];
const expectedImages = (list, tag) => list.map((name) => `${repositoryFor(name)}:${tag}`).sort();

function render(args = []) {
  try {
    return execFileSync("helm", ["template", "openwork-ee", chart, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("Helm is required for the self-hosted release tests. Install helm and put it on PATH.");
    throw error;
  }
}

function writeOverlay(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "isolated-helm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.relative(process.cwd(), path.join(dir, "overlay.yaml"));
  writeFileSync(file, helmValuesOverlay(manifest));
  return file;
}

test("imagePins returns sorted digest pins and ignores the chart artifact", () => {
  const pins = imagePins(manifest);
  assert.deepEqual(pins.map(({ repository }) => repository), names.map(repositoryFor).sort());
  for (const { repository, digest } of manifest.components.filter(({ id }) => id.startsWith("image/"))) {
    assert.deepEqual(pins.find((pin) => pin.repository === repository), {
      repository, tag: version, digest, pinned: `${repository}@${digest}`,
    });
  }
  for (const key of ["repository", "digest"]) {
    const component = { ...manifest.components[0] };
    delete component[key];
    assert.throws(() => imagePins({ ...manifest, components: [component] }), new RegExp(`missing a ${key}`));
  }
});

test("the overlay documents rollback and only sets image.tag", () => {
  const lines = helmValuesOverlay(manifest).trimEnd().split("\n");
  const firstKey = lines.findIndex((line) => !line.startsWith("#"));
  const header = lines.slice(0, firstKey).join("\n");
  assert.ok(header.includes(version));
  assert.ok(header.includes(sourceSha));
  assert.match(header, /removing .* returns .* chart default/i);
  assert.deepEqual(lines.slice(firstKey), ["image:", `  tag: "${version}"`]);
  assert.throws(() => helmValuesOverlay({ ...manifest, version: "latest" }), /isolated release version/);
  assert.throws(() => helmValuesOverlay({ ...manifest, sourceSha: `${sourceSha}\nother: true` }), /source commit SHA/);
});

test("renderedImages extracts sorted unique image scalars", () => {
  const yaml = [
    "  image: unquoted:1 # inline comment",
    '    image: "double-quoted:2"',
    "  - image: 'single-quoted:3' # inline comment",
    "image: unquoted:1",
    "# image: omitted:4",
    'imagePullPolicy: "unrelated"',
  ].join("\r\n");
  assert.deepEqual(renderedImages(yaml), ["double-quoted:2", "single-quoted:3", "unquoted:1"]);
});

test("the chart defaults stay stable, opt-in changes the tags, and removing the overlay restores the exact render", (t) => {
  const chartYaml = readFileSync(path.join(chart, "Chart.yaml"), "utf8");
  const appVersion = /^appVersion:[ \t]+["']?([^"'\s#]+)/m.exec(chartYaml)?.[1];
  assert.ok(appVersion, "Chart.yaml must declare appVersion");
  assert.deepEqual(renderedImages(render()), expectedImages(coreNames, appVersion));

  const stable = render(legacyInference);
  const stableImages = renderedImages(stable);
  assert.deepEqual(stableImages, expectedImages(inferenceNames, appVersion));
  assert.ok(stableImages.every((image) => !image.includes("-iso.")));

  const overlay = writeOverlay(t);
  assert.deepEqual(renderedImages(render(legacyInference)), stableImages);
  const optedIn = render([...legacyInference, "-f", overlay]);
  assert.deepEqual(renderedImages(optedIn), expectedImages(inferenceNames, version));
  assert.deepEqual(verifyRenderedImages(optedIn, manifest), { ok: true, problems: [] });
  assert.equal(render(legacyInference), stable);
});

test("verification catches an enabled component with a stale override", (t) => {
  const yaml = render([...legacyInference, "-f", writeOverlay(t), "--set", "denWeb.image.tag=0.18.76"]);
  const result = verifyRenderedImages(yaml, manifest);
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 1);
  assert.ok(result.problems[0].includes(`${repositoryFor("openwork-den-web")}:0.18.76`));
});

test("both chart-managed companions opt in together and reject a mismatched tag", (t) => {
  const args = [...companions, "-f", writeOverlay(t)];
  const yaml = render(args);
  assert.deepEqual(renderedImages(yaml), expectedImages([...inferenceNames, "openwork-headless-runner", "openwork-workbot"], version));
  assert.deepEqual(verifyRenderedImages(yaml, manifest), { ok: true, problems: [] });
  assert.throws(() => render([...args, "--set", "workbot.image.tag=0.18.76"]), (error) => {
    assert.ok(Number.isInteger(error.status) && error.status !== 0);
    assert.match(error.stderr, /workbot image tag must match Den API and runner/);
    return true;
  });
});

test("deployed digest verification accepts tagged or untagged digest references and ignores unrelated images", () => {
  const pins = imagePins(manifest);
  const observed = pins.map(({ repository, digest, pinned }, index) => (
    index % 2 === 0 ? pinned : `${repository}:${version}@${digest}`
  ));
  observed.push("registry.example.net/other:1");
  assert.deepEqual(verifyDeployedDigests(observed, manifest), { ok: true, problems: [] });

  const [wrong, missing, tagOnly] = pins;
  observed.push(`${wrong.repository}@sha256:${"f".repeat(64)}`, missing.repository, `${tagOnly.repository}:${version}`);
  const result = verifyDeployedDigests(observed, manifest);
  assert.equal(result.ok, false);
  assert.equal(result.problems.length, 3);
  assert.ok(result.problems[0].includes(wrong.digest));
  assert.ok(result.problems[1].includes(`${missing.repository}: expected digest ${missing.digest}, got no digest`));
  assert.ok(result.problems[2].includes(`${tagOnly.repository}:${version}: expected digest ${tagOnly.digest}, got no digest`));
});

test("verification distinguishes registry ports from tags", () => {
  const repository = "registry.example.net:5000/openwork-den-api";
  const digest = `sha256:${"a".repeat(64)}`;
  const withPort = {
    ...manifest,
    components: [{ id: "image/openwork-den-api", version, sourceSha, repository, digest }],
  };
  assert.deepEqual(verifyRenderedImages(`image: ${repository}:${version}`, withPort), { ok: true, problems: [] });
  assert.equal(verifyRenderedImages(`image: ${repository}`, withPort).ok, false);
  assert.deepEqual(verifyDeployedDigests([`${repository}@${digest}`], withPort), { ok: true, problems: [] });
  assert.equal(verifyDeployedDigests([`${repository}:${version}`], withPort).ok, false);
});
