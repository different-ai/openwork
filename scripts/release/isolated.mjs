#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isCanonicalStableVersion, isolatedTagFor, isSourceSha, parseIsolatedVersion, validateOrderingWindow } from "./isolated/identity.mjs";
import { assignRelease, isSelectable, publishRelease, registerDeployment, resolveDeployment, returnToStable, rollbackDeployment } from "./isolated/lane.mjs";
import { buildManifest, componentGroup, digestBytes, manifestDigest, requiredComponentIds, validateManifest, verifyInventory } from "./isolated/manifest.mjs";
import { compareMigrationJournals, preflightReturnToStable } from "./isolated/migrations.mjs";
import { helmValuesOverlay } from "./isolated/selfhost.mjs";
import { createFileStore } from "./isolated/store.mjs";
import { parseWorkflowTriggers, workflowsTriggeredByRefPush } from "./isolated/triggers.mjs";
import { readStableTagVersions } from "./versions.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const usage = `Every command is local and read-only, except that rehearse writes to the named or temporary directory.
No command publishes, tags or deploys.

Usage: node scripts/release/isolated.mjs <command> [options]
  plan --version <X.Y.Z-iso.N> (--sha <40 hex> | --ref <ref>) [--stable <X.Y.Z> ...] [--json]
  verify --manifest <file> --artifacts <directory> [--json]
  helm-values --manifest <file>
  preflight-return --isolated <revision> --stable <revision> [--json]
  rehearse [--store <empty or new directory>] [--json]
  --help`;

const commands = {
  plan: { version: "required", sha: "value", ref: "value", stable: "repeat", json: "switch" },
  verify: { manifest: "required", artifacts: "required", json: "switch" },
  "helm-values": { manifest: "required" },
  "preflight-return": { isolated: "required", stable: "required", json: "switch" },
  rehearse: { store: "value", json: "switch" },
};

function parseArgs(args, spec) {
  const options = Object.create(null);
  const problems = [];
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    const name = flag.slice(2);
    if (!flag.startsWith("--") || !Object.hasOwn(spec, name)) {
      problems.push(`Unknown argument: ${flag}`);
      continue;
    }
    const kind = spec[name];
    if (kind !== "repeat" && Object.hasOwn(options, name)) problems.push(`${flag} may only be given once.`);
    if (kind === "switch") {
      options[name] = true;
      continue;
    }
    const value = args[i + 1];
    if (value === undefined || value === "" || value.startsWith("--")) {
      problems.push(`${flag} requires a value.`);
      if (value === "") i += 1;
      continue;
    }
    i += 1;
    if (kind === "repeat") (options[name] ??= []).push(value);
    else options[name] = value;
  }
  for (const [name, kind] of Object.entries(spec)) {
    if (kind === "required" && !Object.hasOwn(options, name)) {
      const message = `--${name} requires a value.`;
      if (!problems.includes(message)) problems.push(message);
    }
  }
  if (problems.length) throw new Error(problems.join("\n"));
  return options;
}

function git(args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
  });
}

function resolveSourceRef(ref) {
  let sha;
  try {
    sha = git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
  } catch {
    throw new Error(`Could not resolve source ref ${JSON.stringify(ref)} to a commit.`);
  }
  if (!isSourceSha(sha)) throw new Error("Source ref did not resolve to a full 40-hex commit SHA.");
  return sha;
}

function workflowsAtCommit(sha) {
  const prefix = ".github/workflows/";
  let files;
  try {
    files = git(["ls-tree", "-r", "--name-only", "-z", "--end-of-options", sha, "--", ".github/workflows"]);
  } catch {
    throw new Error(`Could not read the workflow tree at ${sha}. Fetch the commit and its tree first.`);
  }
  return parseWorkflowTriggers(files.split("\0").filter((file) => file.startsWith(prefix) && /\.ya?ml$/.test(file))
    .map((file) => {
      try {
        return { file, text: git(["show", "--end-of-options", `${sha}:${file}`]) };
      } catch {
        throw new Error(`Could not read ${JSON.stringify(file)} at ${sha}. Fetch the commit and its workflow files first.`);
      }
    }));
}

function plan({ version, sha, ref, stable }) {
  if (ref !== undefined && (!/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,200}$/.test(ref)
    || ref.includes("..") || ref.includes("//") || /(?:\.lock|[/.])$/.test(ref) || ref === "@")) {
    throw new Error("Invalid source ref: use a branch or ref name without revision operators.");
  }
  const problems = [];
  let sourceSha = null;
  if ((sha === undefined) === (ref === undefined)) problems.push("Specify exactly one of --sha or --ref.");
  if (sha !== undefined) {
    const candidate = sha.toLowerCase();
    if (!isSourceSha(candidate)) {
      problems.push("--sha must be 40 hex characters.");
    } else {
      try {
        git(["cat-file", "-e", "--end-of-options", `${candidate}^{commit}`]);
        if (git(["cat-file", "-t", "--end-of-options", candidate]).trim() !== "commit") {
          throw new Error("Expected a commit object.");
        }
        sourceSha = candidate;
      } catch {
        problems.push(`Source SHA ${candidate} is not available locally as a commit. Fetch it first.`);
      }
    }
  }
  if (ref !== undefined && sha === undefined) {
    try {
      sourceSha = resolveSourceRef(ref);
    } catch (error) {
      problems.push(error.message);
    }
  }

  let stableVersions = stable ?? [];
  if (stable) {
    for (const value of stable) {
      if (!isCanonicalStableVersion(value)) problems.push(`Invalid --stable version ${JSON.stringify(value)}: expected X.Y.Z.`);
    }
  } else {
    try {
      stableVersions = readStableTagVersions(root);
      if (!stableVersions.some(isCanonicalStableVersion)) {
        problems.push("No stable release tags found locally. Supply the released versions with --stable.");
      }
    } catch (error) {
      problems.push(`Could not read stable tags: ${error.message}`);
    }
  }
  const ordering = validateOrderingWindow({ version, stableVersions });
  problems.push(...ordering.problems);

  const tag = parseIsolatedVersion(version) ? isolatedTagFor(version) : null;
  const workflows = [];
  let workflowsCheckedAt;
  if (tag !== null && sourceSha !== null) {
    try {
      const triggers = workflowsAtCommit(sourceSha);
      workflowsCheckedAt = sourceSha;
      for (const gitRef of [`refs/tags/${tag}`, `refs/heads/${tag}`]) {
        for (const workflow of workflowsTriggeredByRefPush({ ref: gitRef, workflows: triggers })) {
          workflows.push({ ref: gitRef, ...workflow });
          problems.push(`${gitRef} would trigger ${workflow.file} (${workflow.reason}).`);
        }
      }
    } catch (error) {
      problems.push(`Could not check workflow triggers: ${error.message}`);
    }
  }
  const note = ref !== undefined && sourceSha !== null && sha === undefined
    ? "Ref resolved once. From here on, only the SHA is used."
    : undefined;
  return { ok: problems.length === 0, version, tag, sourceSha, currentStable: ordering.currentStable,
    successor: ordering.successor, workflows, workflowsCheckedAt, note, problems };
}

function readManifestJson(file) {
  const label = `--manifest ${JSON.stringify(file)}`;
  let text;
  try {
    if (!statSync(file).isFile()) throw new Error("Not a regular file.");
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`Cannot read ${label}: expected a readable regular file.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON in ${label}.`);
  }
}

function readManifest(file) {
  const manifest = readManifestJson(file);
  const { ok, problems } = validateManifest(manifest);
  if (!ok) throw new Error(`Invalid isolated release manifest:\n- ${problems.join("\n- ")}`);
  return manifest;
}

function within(directory, file) {
  const rel = relative(directory, file);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function verify({ manifest: file, artifacts }) {
  const manifest = readManifestJson(file);
  const validation = validateManifest(manifest);
  if (!validation.ok) return validation;
  const directory = realpathSync(artifacts);
  if (!statSync(directory).isDirectory()) throw new Error("--artifacts must be a directory.");
  const pathProblems = new Map();
  const result = await verifyInventory(manifest, ({ id }) => {
    const refuseEscape = () => {
      pathProblems.set(`Cannot read artifact: ${id}.`, `Artifact path escapes --artifacts: ${id}.`);
      throw new Error("Artifact path escapes --artifacts.");
    };
    try {
      const candidate = resolve(directory, id);
      if (!within(directory, candidate)) refuseEscape();
      const parent = realpathSync(dirname(candidate));
      if (parent !== directory && !within(directory, parent)) refuseEscape();
      const resolved = realpathSync(join(parent, basename(candidate)));
      if (!within(directory, resolved)) refuseEscape();
      if (!statSync(resolved).isFile()) throw new Error("Expected a regular artifact file.");
      return readFileSync(resolved);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  });

  const groups = {};
  for (const component of manifest.components) {
    const summary = groups[componentGroup(component.id)] ??= { artifacts: 0, pins: 0, notApplicable: 0 };
    if (Object.hasOwn(component, "digest")) summary.artifacts += 1;
    else if (Object.hasOwn(component, "pin")) summary.pins += 1;
    else summary.notApplicable += 1;
  }
  return { ...result, problems: result.problems.map((problem) => pathProblems.get(problem) ?? problem),
    manifestDigest: manifestDigest(manifest), groups };
}

function rehearsalRelease(version, sourceSha, stableVersion) {
  const objects = new Map();
  const components = requiredComponentIds().map((id) => {
    const group = componentGroup(id);
    if (group === "runtime") return { id, pin: id === "runtime/opencode-v1" ? "v1.18.33" : "2.4.3" };
    const bytes = Buffer.from(`Synthetic ${id} for ${version} at ${sourceSha}\n`);
    objects.set(id, bytes);
    const repository = group === "images" || group === "chart" ? { repository: `registry.example/isolated/${id}` } : {};
    return { id, version, sourceSha, digest: digestBytes(bytes), ...repository };
  });
  return { manifest: buildManifest({ version, sourceSha, components }), objects, stableVersions: [stableVersion] };
}

function prepareStore(input) {
  const absolute = resolve(input);
  let parent;
  try {
    parent = realpathSync(dirname(absolute));
    if (!statSync(parent).isDirectory()) throw new Error("Not a directory.");
  } catch {
    throw new Error("--store parent must already exist and be a directory.");
  }
  const directory = join(parent, basename(absolute));
  const checkout = statSync(root);
  const isCheckout = (stat) => stat?.dev === checkout.dev && stat.ino === checkout.ino;
  const outsideCheckout = () => new Error("--store must be outside the repository checkout.");
  // Compare directory identity as well as resolving symlinks, for case-insensitive filesystems.
  for (let ancestor = parent;; ancestor = dirname(ancestor)) {
    if (isCheckout(statSync(ancestor))) throw outsideCheckout();
    if (ancestor === dirname(ancestor)) break;
  }
  const entry = lstatSync(directory, { throwIfNoEntry: false });
  if (isCheckout(entry)) throw outsideCheckout();
  if (!entry) mkdirSync(directory);
  else if (!entry.isDirectory() || readdirSync(directory).length !== 0) {
    throw new Error("--store must be an empty or new directory, not a symlink.");
  }
  return directory;
}

export async function rehearse({ storeDirectory, now = new Date().toISOString() } = {}) {
  const directory = storeDirectory === undefined
    ? mkdtempSync(join(tmpdir(), "isolated-rehearsal-"))
    : prepareStore(storeDirectory);
  try {
    const stable = "1.2.3";
    const successor = "1.2.4";
    const firstVersion = `${successor}-iso.1`;
    const secondVersion = `${successor}-iso.2`;
    const managed = "dep_000001";
    const self = "dep_000002";
    const control = "dep_000003";
    const defaults = { githubLatest: `v${stable}`, imageTag: stable, chartVersion: stable,
      managedDefaults: { aws: stable, gcp: stable } };
    const store = createFileStore(directory);
    const first = rehearsalRelease(firstVersion, "a".repeat(40), stable);
    const second = rehearsalRelease(secondVersion, "b".repeat(40), stable);
    const approve = (action, deploymentId, target) => ({
      requestedBy: "operator-a", approvedBy: "operator-b", reason: "Local rehearsal",
      action, deploymentId, target, revision: store.readDeployment(deploymentId).revision,
    });
    const assign = (deploymentId, version, approval = approve("assign", deploymentId, version)) =>
      assignRelease(store, { deploymentId, version, approval, now });
    const returnStable = (deploymentId, migrationPreflight) => returnToStable(store, {
      deploymentId, stableVersion: successor, migrationPreflight, approval: approve("return", deploymentId, successor), now,
    });
    const expectActive = async (deploymentId, type, version) => {
      const active = await resolveDeployment(store, deploymentId);
      assert.equal(active.type, type, `${deploymentId}: unexpected release type.`);
      assert.equal(active.version, version, `${deploymentId}: unexpected release version.`);
      if (type === "stable") assert.deepEqual(active.defaults, defaults, `${deploymentId}: stable defaults changed.`);
      else assert.equal(active.manifestDigest, manifestDigest(version === firstVersion ? first.manifest : second.manifest));
    };
    const stableBytes = JSON.stringify(defaults, null, 2) + "\n";
    const stableFingerprint = digestBytes(stableBytes);
    let controlFingerprint;
    const unchanged = async () => {
      assert.equal(store.stableFingerprint(), stableFingerprint, "Stable defaults bytes changed.");
      assert.equal(store.fingerprintDeployment(control), controlFingerprint, "Control deployment bytes changed.");
      await expectActive(control, "stable", stable);
    };
    const expectSelect = async (version, value) =>
      assert.equal(await isSelectable(store, version), value, `Unexpected selectability for ${version}.`);
    const expectUnpublished = async (version, before) => {
      assert.equal(store.readManifest(version), null, "An unverified manifest was written.");
      await expectSelect(version, false);
      await assert.rejects(assign(managed, version), { code: "not_selectable" });
      assert.equal(store.fingerprintDeployment(managed), before);
    };
    const journal = [{ idx: 1, tag: "0001_rehearsal", when: 1 }];
    const historyCheck = (stableHistory) => ({
      ...compareMigrationJournals({ isolated: journal, stable: stableHistory }),
      stableRevision: `v${successor}`, isolatedRevision: first.manifest.sourceSha,
    });
    const steps = [];
    let upgradeApproval;
    const actions = [
      ["seed stable defaults and three deployments", async () => {
        writeFileSync(join(directory, "stable.json"), stableBytes, { flag: "wx" });
        for (const [id, kind] of [[managed, "managed"], [self, "self-deployed"], [control, "managed"]]) {
          registerDeployment(store, { id, kind, runningVersion: stable, now });
          await expectActive(id, "stable", stable);
        }
        controlFingerprint = store.fingerprintDeployment(control);
        assert.match(controlFingerprint, /^sha256:/);
      }],
      ["interrupt first local publication and refuse assignment", async () => {
        const before = store.fingerprintDeployment(managed);
        const interruption = new Error("Synthetic upload interruption");
        let staged;
        await assert.rejects(publishRelease(store, { ...first, objects: ({ id }) => {
          if (staged !== undefined) throw interruption;
          staged = id;
          return first.objects.get(id);
        } }), (error) => error === interruption);
        assert.deepEqual(store.readObject(firstVersion, staged), first.objects.get(staged));
        await expectUnpublished(firstVersion, before);
        await expectActive(self, "stable", stable);
      }],
      ["refuse publication and assignment when supplied artifact bytes do not match", async () => {
        const before = store.fingerprintDeployment(managed);
        const id = [...first.objects.keys()].at(-1);
        const objects = new Map(first.objects).set(id, Buffer.from("Synthetic corrupt bytes"));
        await assert.rejects(publishRelease(store, { ...first, objects }), {
          code: "inventory", message: `Digest mismatch for artifact: ${id}.`,
        });
        await expectUnpublished(firstVersion, before);
      }],
      ["refuse publication when the staged inventory fails readback", async () => {
        const before = store.fingerprintDeployment(managed);
        const id = [...first.objects.keys()].at(-1);
        const failedReadback = { ...store, readObject: (version, componentId) =>
          componentId === id ? Buffer.from("Synthetic corrupt readback") : store.readObject(version, componentId) };
        await assert.rejects(publishRelease(failedReadback, first), {
          code: "inventory", message: `Digest mismatch for artifact: ${id}.`,
        });
        await expectUnpublished(firstVersion, before);
      }],
      ["complete first local publication", async () => {
        const result = await publishRelease(store, first);
        assert.deepEqual(result.objects, { created: 0, reused: first.objects.size });
        assert.equal(result.manifestDigest, manifestDigest(first.manifest));
        await expectSelect(firstVersion, true);
        await expectActive(managed, "stable", stable);
        await expectActive(self, "stable", stable);
      }],
      ["refuse an approval with the same requester and approver", async () => {
        const before = store.fingerprintDeployment(managed);
        const approval = approve("assign", managed, firstVersion);
        approval.approvedBy = approval.requestedBy;
        await assert.rejects(assign(managed, firstVersion, approval), { code: "approval" });
        assert.equal(store.fingerprintDeployment(managed), before);
      }],
      ["opt in managed deployment only", async () => {
        const before = store.fingerprintDeployment(self);
        await assign(managed, firstVersion);
        await expectActive(managed, "isolated", firstVersion);
        await expectActive(self, "stable", stable);
        assert.equal(store.fingerprintDeployment(self), before);
      }],
      ["opt in self-deployed deployment", async () => {
        const before = store.fingerprintDeployment(managed);
        await assign(self, firstVersion);
        await expectActive(self, "isolated", firstVersion);
        await expectActive(managed, "isolated", firstVersion);
        assert.equal(store.fingerprintDeployment(managed), before);
      }],
      ["keep the control deployment on stable without opting it in", unchanged],
      ["complete second local publication", async () => {
        const result = await publishRelease(store, second);
        assert.equal(result.manifestDigest, manifestDigest(second.manifest));
        await expectSelect(secondVersion, true);
        await expectActive(managed, "isolated", firstVersion);
        await expectActive(self, "isolated", firstVersion);
      }],
      ["upgrade managed deployment to the second isolated release", async () => {
        const before = store.readDeployment(managed).active;
        upgradeApproval = approve("assign", managed, secondVersion);
        const updated = await assign(managed, secondVersion, upgradeApproval);
        assert.deepEqual(updated.lastKnownGood, before);
        await expectActive(managed, "isolated", secondVersion);
        await expectActive(self, "isolated", firstVersion);
      }],
      ["roll back managed deployment to the first isolated release", async () => {
        const before = store.fingerprintDeployment(self);
        const updated = await rollbackDeployment(store, { deploymentId: managed,
          approval: approve("rollback", managed, firstVersion), now });
        assert.equal(updated.history.at(-1).action, "rollback");
        await expectActive(managed, "isolated", firstVersion);
        await expectActive(self, "isolated", firstVersion);
        assert.equal(store.fingerprintDeployment(self), before);
      }],
      ["refuse a replayed approval after rollback", async () => {
        const before = store.fingerprintDeployment(managed);
        await assert.rejects(assign(managed, secondVersion, upgradeApproval), { code: "approval" });
        assert.equal(store.fingerprintDeployment(managed), before);
      }],
      ["refuse stable return with an isolated-ahead migration history", async () => {
        const result = historyCheck([]);
        assert.equal(result.state, "isolated-ahead");
        for (const id of [managed, self]) {
          const before = store.fingerprintDeployment(id);
          await assert.rejects(returnStable(id, result), { code: "migration_history" });
          assert.equal(store.fingerprintDeployment(id), before);
          await expectActive(id, "isolated", firstVersion);
        }
      }],
      ["return both deployments to the stable successor", async () => {
        const result = historyCheck(journal);
        assert.equal(result.state, "identical");
        for (const id of [managed, self]) {
          const previous = store.readDeployment(id).active;
          const updated = await returnStable(id, result);
          assert.equal(updated.history.at(-1).action, "return");
          assert.deepEqual(updated.lastKnownGood, previous);
          await expectActive(id, "stable", successor);
          await unchanged();
        }
      }],
    ];

    for (const [name, action] of actions) {
      if (steps.some(({ ok }) => !ok)) {
        steps.push({ name, ok: false, detail: "Not run after the earlier failure." });
        continue;
      }
      const problems = [];
      try {
        await action();
      } catch (error) {
        problems.push(error.message);
      }
      if (controlFingerprint !== undefined) {
        try {
          await unchanged();
        } catch (error) {
          problems.push(error.message);
        }
      }
      steps.push({ name, ok: problems.length === 0, detail: problems.join(" ").replace(/\s+/g, " ") });
    }
    return { ok: steps.every(({ ok }) => ok), steps };
  } finally {
    if (storeDirectory === undefined) rmSync(directory, { recursive: true, force: true });
  }
}

function report(result, { json }, print) {
  if (json) console.log(JSON.stringify(result));
  else print();
  if (!result.ok) {
    const problems = result.problems ?? result.steps.filter(({ ok }) => !ok).map(({ name, detail }) => `FAIL  ${name}: ${detail}`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exitCode = 1;
  }
}

async function main([command, ...args]) {
  if (command === "--help" && args.length === 0) {
    console.log(usage);
    return;
  }
  if (!Object.hasOwn(commands, command)) {
    if (command !== undefined) console.error(`Unknown command: ${command}`);
    console.error(usage);
    process.exitCode = 1;
    return;
  }

  const options = parseArgs(args, commands[command]);
  if (command === "plan") {
    const result = plan(options);
    report(result, options, () => {
      if (result.ok) {
        console.log(`Version: ${result.version}\nTag: ${result.tag}\nSource SHA: ${result.sourceSha}`);
        if (result.note) console.log(result.note);
        console.log(`Current stable: ${result.currentStable}\nSuccessor: ${result.successor}`);
      }
      if (result.workflowsCheckedAt) console.log(`workflows checked at ${result.workflowsCheckedAt}`);
      if (result.ok) console.log("workflows started by this ref: none");
    });
  } else if (command === "verify") {
    const result = await verify(options);
    report(result, options, () => {
      if (!result.ok) return;
      console.log(`Manifest digest: ${result.manifestDigest}`);
      for (const [group, { artifacts, pins, notApplicable }] of Object.entries(result.groups).sort()) {
        console.log(`${group}: ${artifacts} artifacts, ${pins} pins, ${notApplicable} not applicable`);
      }
    });
  } else if (command === "helm-values") {
    process.stdout.write(helmValuesOverlay(readManifest(options.manifest)));
  } else if (command === "preflight-return") {
    const result = preflightReturnToStable({ isolatedRevision: options.isolated, stableRevision: options.stable });
    report(result, options, () => {
      console.log(`Migration preflight: ${result.state}`);
      if (result.isolatedResolvedRef) console.log(`Isolated journal read from ${result.isolatedResolvedRef}`);
      if (result.stableResolvedRef) console.log(`Stable journal read from ${result.stableResolvedRef}`);
    });
  } else {
    const result = await rehearse({ storeDirectory: options.store });
    report(result, options, () => {
      for (const { name, ok } of result.steps) {
        if (ok) console.log(`ok  ${name}`);
      }
      const passed = result.steps.filter(({ ok }) => ok).length;
      console.log(`Rehearsal ${result.ok ? "passed" : "failed"}: ${passed}/${result.steps.length} steps passed.`);
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
