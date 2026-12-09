import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { rehearse } from "../isolated.mjs";
import { buildManifest, componentGroup, digestBytes, manifestDigest, requiredComponentIds } from "./manifest.mjs";
import { createFileStore } from "./store.mjs";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const script = "scripts/release/isolated.mjs";
const version = "1.2.4-iso.1";
const sourceSha = "a".repeat(40);
const stable = "1.2.3";
const bundle = "managed/aws/bundle";
const template = "managed/aws/template";

function cli(args, env = process.env) {
  return execFileSync(process.execPath, [script, ...args], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function fails(args, ...patterns) {
  assert.throws(() => cli(args), (error) => {
    assert.equal(error.status, 1);
    for (const pattern of patterns) assert.match(error.stderr, pattern);
    return true;
  });
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "isolated-cli-test-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function inventory(t) {
  const directory = fixture(t);
  const artifacts = join(directory, "artifacts");
  const file = join(directory, "manifest.json");
  const components = requiredComponentIds().map((id) => {
    const group = componentGroup(id);
    if (group === "runtime") return { id, pin: "1.0.0" };
    if (group !== "managed/aws") return { id, notApplicable: "Not part of this test fixture." };
    const bytes = Buffer.from(`Synthetic artifact for ${id}\n`);
    const path = join(artifacts, id);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    return { id, version, sourceSha, digest: digestBytes(bytes) };
  });
  const manifest = buildManifest({ version, sourceSha, components });
  writeFileSync(file, JSON.stringify(manifest));
  const manifestArgs = ["--manifest", relative(root, file)];
  return { directory, artifacts, file, manifest, manifestArgs,
    verifyArgs: ["verify", ...manifestArgs, "--artifacts", relative(root, artifacts)] };
}

const planArgs = ["plan", "--version", version, "--sha", sourceSha, "--stable", stable];

test("usage declares the local-only boundary and describes all five commands", () => {
  const text = cli(["--help"]);
  assert.match(text, /^Every command is local and read-only.*\nNo command publishes, tags or deploys\./);
  for (const command of ["plan", "verify", "helm-values", "preflight-return", "rehearse"]) {
    assert.ok(text.includes(`  ${command} `));
  }
  fails([], /Usage:/);
  fails(["publish"], /Unknown command: publish/, /Usage:/);
});

test("plan with a literal SHA and repeated stable versions prints the ordering and guard result", () => {
  const args = [...planArgs, "--stable", "1.1.9"];
  const text = cli(args);
  assert.match(text, /Version: 1\.2\.4-iso\.1/);
  assert.match(text, /Tag: isolated\/1\.2\.4-iso\.1/);
  assert.ok(text.includes(`Source SHA: ${sourceSha}`));
  assert.match(text, /Current stable: 1\.2\.3\nSuccessor: 1\.2\.4/);
  assert.match(text, /workflows started by this ref: none/);
  const result = JSON.parse(cli([...args, "--json"]));
  assert.deepEqual(result, {
    ok: true, version, tag: `isolated/${version}`, sourceSha,
    currentStable: stable, successor: "1.2.4", workflows: [], problems: [],
  });
});

test("plan resolves HEAD to a 40-hex SHA and states that only the SHA is used from then on", () => {
  const text = cli(["plan", "--version", version, "--ref", "HEAD", "--stable", stable]);
  assert.match(text, /^Source SHA: [a-f0-9]{40}$/m);
  assert.match(text, /Ref resolved once.*only the SHA is used/);
});

test("plan rejects invalid versions, a released base, and malformed SHAs", () => {
  for (const invalid of ["1.2.4", `v${version}`]) {
    fails(["plan", "--version", invalid, "--sha", sourceSha, "--stable", stable], /not an isolated release version/);
  }
  fails([...planArgs, "--stable", "1.2.4"], /does not sort above the current stable/);
  fails(["plan", "--version", version, "--sha", "a".repeat(39), "--stable", "1.2.4"],
    /--sha must be 40 hex/, /does not sort above the current stable/);
  fails([...planArgs, "--stable", "v1.2.4"], /Invalid --stable version/);
});

test("plan refuses option-like refs and revision operators", () => {
  const args = ["plan", "--version", version, "--stable", stable, "--ref"];
  fails([...args, "--upload-pack=x"], /--ref requires a value/, /Unknown argument: --upload-pack=x/);
  for (const ref of ["-x", "HEAD..HEAD", "HEAD^{commit}", "HEAD@{1}", "HEAD:path", "HEAD x", "HEAD\\x"]) {
    fails([...args, ref], /Invalid source ref/);
  }
  fails([...planArgs, "--ref", "HEAD"], /exactly one of --sha or --ref/);
});

test("flag parsing rejects missing values, unknown flags, and repeats of single-value flags", () => {
  fails([...planArgs, "--version", version], /--version may only be given once/);
  fails([...planArgs, "--stable", "--json"], /--stable requires a value/);
  fails(["verify", "--manifest"], /--manifest requires a value/, /--artifacts requires a value/);
  fails(["helm-values", "--manifest", "ignored.json", "--json"], /Unknown argument: --json/);
});

test("verify prints a digest and a per-group summary for a nested artifact inventory", (t) => {
  const { manifest, verifyArgs } = inventory(t);
  const text = cli(verifyArgs);
  assert.ok(text.includes(`Manifest digest: ${manifestDigest(manifest)}`));
  assert.match(text, /managed\/aws: 2 artifacts, 0 pins, 0 not applicable/);
  const result = JSON.parse(cli([...verifyArgs, "--json"]));
  assert.equal(result.ok, true);
  assert.equal(result.manifestDigest, manifestDigest(manifest));
  assert.deepEqual(result.groups["managed/aws"], { artifacts: 2, pins: 0, notApplicable: 0 });
  assert.deepEqual(result.groups.runtime, { artifacts: 0, pins: 2, notApplicable: 0 });
});

test("verify reports missing and tampered artifacts together", (t) => {
  const { artifacts, verifyArgs } = inventory(t);
  rmSync(join(artifacts, bundle));
  writeFileSync(join(artifacts, template), "tampered");
  fails(verifyArgs, /Missing artifact: managed\/aws\/bundle/, /Digest mismatch for artifact: managed\/aws\/template/);
});

test("verify rejects components from a different source and traversal ids before reading any artifacts", (t) => {
  const { file, manifest, verifyArgs, artifacts } = inventory(t);
  manifest.components.find(({ id }) => id === bundle).sourceSha = "b".repeat(40);
  manifest.components.find(({ id }) => id === template).id = "../outside";
  writeFileSync(file, JSON.stringify(manifest));
  rmSync(artifacts, { recursive: true });
  fails(verifyArgs, /managed\/aws\/bundle sourceSha must match/, /\.\.\/outside has an unknown component id/);
});

test("verify refuses a symlink to an artifact outside the supplied directory", (t) => {
  const { directory, artifacts, verifyArgs } = inventory(t);
  const symlink = join(artifacts, bundle);
  const outside = join(directory, "outside");
  rmSync(symlink);
  writeFileSync(outside, `Synthetic artifact for ${bundle}\n`);
  symlinkSync(relative(dirname(symlink), outside), symlink);
  fails(verifyArgs, /Artifact path escapes --artifacts: managed\/aws\/bundle/);
});

test("helm-values validates its manifest and the overlay only sets image.tag", (t) => {
  const { manifestArgs, file } = inventory(t);
  const args = ["helm-values", ...manifestArgs];
  const text = cli(args);
  assert.deepEqual(text.trimEnd().split("\n").filter((line) => !line.startsWith("#")), ["image:", `  tag: "${version}"`]);
  writeFileSync(file, "{}");
  fails(args, /Invalid isolated release manifest/);
});

test("preflight-return reports identical journals for HEAD against HEAD", () => {
  const args = ["preflight-return", "--isolated", "HEAD", "--stable", "HEAD"];
  assert.match(cli(args), /Migration preflight: identical/);
  const result = JSON.parse(cli([...args, "--json"]));
  assert.equal(result.ok, true);
  assert.equal(result.state, "identical");
  assert.deepEqual(result.problems, []);
});

test("rehearse runs the ordered lifecycle and removes the automatic temp store", (t) => {
  const directory = fixture(t);
  const env = { ...process.env, TMPDIR: directory, TEMP: directory, TMP: directory };
  const result = JSON.parse(cli(["rehearse", "--json"], env));
  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map(({ name }) => name), [
    "seed stable defaults and three deployments",
    "interrupt first local publication and refuse assignment",
    "complete first local publication",
    "opt in managed deployment only",
    "opt in self-deployed deployment",
    "complete second local publication",
    "upgrade managed deployment to the second isolated release",
    "roll back managed deployment to the first isolated release",
    "refuse stable return with an isolated-ahead migration history",
    "return both deployments to the stable successor",
  ]);
  assert.ok(result.steps.every(({ ok, detail }) => ok && typeof detail === "string"));
  assert.deepEqual(readdirSync(directory), []);
  const text = cli(["rehearse"], env);
  assert.equal(text.match(/^ok  /gm)?.length, result.steps.length);
  assert.match(text, /Rehearsal passed: 10\/10 steps passed/);
  assert.deepEqual(readdirSync(directory), []);
});

test("rehearse accepts a new named store and refuses to reuse it when non-empty", async (t) => {
  const storeDirectory = join(fixture(t), "store");
  const now = "2026-01-01T00:00:00.000Z";
  const result = await rehearse({ storeDirectory, now });
  assert.equal(result.ok, true);
  const store = createFileStore(storeDirectory);
  assert.deepEqual(store.readDeployment("dep_000001").active, { type: "stable", version: "1.2.4" });
  assert.equal(store.readDeployment("dep_000002").history.at(-1).at, now);
  const fingerprint = store.fingerprintDeployment("dep_000001");
  fails(["rehearse", "--store", relative(root, storeDirectory)], /--store must be an empty or new directory/);
  assert.equal(store.fingerprintDeployment("dep_000001"), fingerprint);
});
