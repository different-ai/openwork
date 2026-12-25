import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

function cli(args, { cwd = root, env = process.env } = {}) {
  return execFileSync(process.execPath, [script, ...args], { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function failure(run) {
  let output;
  assert.throws(run, (error) => {
    assert.equal(error.status, 1);
    assert.doesNotMatch(error.stderr, /    at /);
    output = { stdout: error.stdout, stderr: error.stderr };
    return true;
  });
  return output;
}

function fails(args, ...patterns) {
  const { stderr } = failure(() => cli(args));
  for (const pattern of patterns) assert.match(stderr, pattern);
  return stderr;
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
    if (group === "runtime") return { id, pin: id === "runtime/opencode-v1" ? "v1.18.33" : "2.4.6" };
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

function workflowRepository(t) {
  const cwd = fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (message) => {
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet", "--template=");
  for (const file of ["scripts/release", ".github/scripts/ee-image-inputs.mjs", ".github/scripts/build-inputs.mjs"]) {
    const dest = join(cwd, file);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(root, file), dest, { recursive: true });
  }
  mkdirSync(join(cwd, ".github/workflows"));
  writeFileSync(join(cwd, ".github/workflows/safe.yml"), "name: Safe\non: workflow_dispatch\n");
  const safe = commit("Add harmless workflow");
  const workflow = ".github/workflows/unfiltered.yml";
  writeFileSync(join(cwd, workflow), "name: Unfiltered\non: push\n");
  const unsafe = commit("Add unfiltered push");
  git("checkout", "--quiet", "--detach", safe);
  return { cwd, git, safe, unsafe, workflow };
}

test("plan reports ordering and checks workflows at the supplied SHA, not in the checkout", (t) => {
  const { cwd, git, safe, unsafe, workflow } = workflowRepository(t);
  const args = (sha) => ["plan", "--version", version, "--sha", sha, "--stable", stable, "--stable", "1.1.9"];
  const text = cli(args(safe), { cwd });
  assert.match(text, /Version: 1\.2\.4-iso\.1/);
  assert.match(text, /Tag: isolated\/1\.2\.4-iso\.1/);
  assert.ok(text.includes(`Source SHA: ${safe}`));
  assert.match(text, /Current stable: 1\.2\.3\nSuccessor: 1\.2\.4/);
  assert.ok(text.includes(`workflows checked at ${safe}`));
  assert.match(text, /workflows started by this ref: none/);
  const result = JSON.parse(cli([...args(safe), "--json"], { cwd }));
  assert.deepEqual(result, {
    ok: true, version, tag: `isolated/${version}`, sourceSha: safe, workflowsCheckedAt: safe,
    currentStable: stable, successor: "1.2.4", workflows: [], problems: [],
  });
  assert.equal(git("rev-parse", "HEAD"), safe);
  const { stdout, stderr } = failure(() => cli(args(unsafe), { cwd }));
  assert.ok(stdout.includes(`workflows checked at ${unsafe}`));
  for (const kind of ["heads", "tags"]) {
    assert.ok(stderr.includes(`refs/${kind}/isolated/${version} would trigger ${workflow} (push).`));
  }

  const directoryTree = git("rev-parse", `${unsafe}:.github/workflows`);
  rmSync(join(cwd, ".git/objects", directoryTree.slice(0, 2), directoryTree.slice(2)));
  const unreadable = failure(() => cli(args(unsafe), { cwd }));
  assert.doesNotMatch(unreadable.stdout, /workflows checked|workflows started/);
  assert.match(unreadable.stderr, /Could not read the workflow tree/);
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

test("plan asks for a fetch when a literal SHA is not a local commit", () => {
  fails(planArgs, /not available locally as a commit.*Fetch it first/);
});

test("plan refuses option-like refs and revision operators", () => {
  const args = ["plan", "--version", version, "--stable", stable, "--ref"];
  fails([...args, "--upload-pack=x"], /--ref requires a value/, /Unknown argument: --upload-pack=x/);
  for (const ref of ["-x", "HEAD..HEAD", "HEAD^{commit}", "HEAD@{1}", "HEAD:path", "HEAD x", "HEAD\\x",
    "HEAD;id", "$(id)", "@", "@{-1}", "HEAD^{tree}", "-n", "a..b", "a.lock", "a//b", "a/", "a."]) {
    const { stderr } = failure(() => cli(["plan", "--version", version, "--ref", ref], {
      env: { ...process.env, PATH: "" },
    }));
    assert.match(stderr, /^Invalid source ref:[^\n]*\n$/);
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
  if (process.platform === "win32") mkdirSync(outside);
  else writeFileSync(outside, `Synthetic artifact for ${bundle}\n`);
  symlinkSync(relative(dirname(symlink), outside), symlink, "junction");
  fails(verifyArgs, /Artifact path escapes --artifacts: managed\/aws\/bundle/);
});

test("verify refuses an intermediate symlink even if the final file resolves back inside", (t) => {
  const { directory, artifacts, verifyArgs } = inventory(t);
  const parent = join(artifacts, "managed/aws");
  const outside = join(directory, "outside");
  renameSync(parent, outside);
  symlinkSync(relative(dirname(parent), outside), parent, "junction");
  const inside = join(artifacts, "real-bundle");
  renameSync(join(outside, "bundle"), inside);
  symlinkSync(relative(outside, inside), join(outside, "bundle"), "junction");
  fails(verifyArgs, /Artifact path escapes --artifacts: managed\/aws\/bundle/);
});

test("verify reports unreadable manifests and invalid JSON in one line", (t) => {
  const { directory, file, verifyArgs, artifacts } = inventory(t);
  const args = (manifest) => ["verify", "--manifest", relative(root, manifest), "--artifacts", relative(root, artifacts)];
  for (const manifest of [directory, join(directory, "missing.json")]) {
    fails(args(manifest), /^Cannot read --manifest[^\n]*\n$/);
  }
  writeFileSync(file, '{\n"components": invalid\n}');
  fails(verifyArgs, /^Invalid JSON in --manifest[^\n]*\n$/);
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
  assert.match(cli(args), /Migration preflight: identical\nIsolated journal read from HEAD\nStable journal read from HEAD/);
  const result = JSON.parse(cli([...args, "--json"]));
  assert.equal(result.ok, true);
  assert.equal(result.state, "identical");
  assert.deepEqual(result.problems, []);
});

test("preflight-return labels noncanonical and unknown revisions as unreadable", () => {
  const args = ["preflight-return", "--isolated", "HEAD^{tree}", "--stable", "v99991.99992.99993"];
  const { stdout, stderr } = failure(() => cli(args));
  assert.match(stdout, /Migration preflight: unreadable/);
  assert.match(stderr, /^- isolated side: Invalid migration revision[^\n]*\n- stable side: v99991\.99992\.99993: could not read the migration journal at refs\/tags\/v99991\.99992\.99993\.\n$/);
  const json = failure(() => cli([...args, "--json"]));
  assert.equal(JSON.parse(json.stdout).state, "unreadable");
  assert.equal(json.stderr, stderr);
});

test("rehearse runs the ordered lifecycle and removes the automatic temp store", (t) => {
  const directory = fixture(t);
  const env = { ...process.env, TMPDIR: directory, TEMP: directory, TMP: directory };
  const result = JSON.parse(cli(["rehearse", "--json"], { env }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.steps.map(({ name }) => name), [
    "seed stable defaults and three deployments",
    "interrupt first local publication and refuse assignment",
    "refuse publication and assignment when supplied artifact bytes do not match",
    "refuse publication when the staged inventory fails readback",
    "complete first local publication",
    "refuse an approval with the same requester and approver",
    "opt in managed deployment only",
    "opt in self-deployed deployment",
    "keep the control deployment on stable without opting it in",
    "complete second local publication",
    "upgrade managed deployment to the second isolated release",
    "roll back managed deployment to the first isolated release",
    "refuse a replayed approval after rollback",
    "refuse stable return with an isolated-ahead migration history",
    "return both deployments to the stable successor",
  ]);
  assert.ok(result.steps.every(({ ok, detail }) => ok && typeof detail === "string"));
  assert.deepEqual(readdirSync(directory), []);
  const text = cli(["rehearse"], { env });
  assert.deepEqual(text.split("\n").filter((line) => line.startsWith("ok  ")), result.steps.map(({ name }) => `ok  ${name}`));
  assert.match(text, /Rehearsal passed: 15\/15 steps passed/);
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

test("rehearse checks and writes through the same normalized store path", (t) => {
  const directory = fixture(t);
  const checkedByRawPath = join(directory, "nested/store");
  const writtenByNormalizedPath = join(directory, "store");
  mkdirSync(join(directory, "nested/child"), { recursive: true });
  mkdirSync(checkedByRawPath);
  mkdirSync(writtenByNormalizedPath);
  writeFileSync(join(writtenByNormalizedPath, "existing"), "keep");
  symlinkSync("nested/child", join(directory, "link"), "junction");
  fails(["rehearse", "--store", `${relative(root, directory)}/link/../store`], /--store must be an empty or new directory/);
  assert.deepEqual(readdirSync(writtenByNormalizedPath), ["existing"]);
  assert.deepEqual(readdirSync(checkedByRawPath), []);
});

test("rehearse refuses missing parents, final symlinks and stores inside the checkout", (t) => {
  const directory = fixture(t);
  const missing = join(directory, "new-parent");
  fails(["rehearse", "--store", relative(root, join(missing, "new-store"))], /--store parent must already exist/);
  assert.equal(existsSync(missing), false);
  mkdirSync(join(directory, "empty"));
  const link = join(directory, "link");
  symlinkSync("empty", link, "junction");
  fails(["rehearse", "--store", relative(root, link)], /--store must be an empty or new directory, not a symlink/);
  assert.deepEqual(readdirSync(join(directory, "empty")), []);
  fails(["rehearse", "--store", "scripts/release/isolated"], /--store must be outside the repository checkout/);
});
