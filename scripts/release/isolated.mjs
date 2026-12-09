#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isCanonicalStableVersion, isolatedTagFor, isSourceSha, parseIsolatedVersion, validateOrderingWindow } from "./isolated/identity.mjs";
import { assignRelease, isSelectable, publishRelease, registerDeployment, resolveDeployment, returnToStable, rollbackDeployment } from "./isolated/lane.mjs";
import { buildManifest, componentGroup, digestBytes, manifestDigest, requiredComponentIds, validateManifest, verifyInventory } from "./isolated/manifest.mjs";
import { compareMigrationJournals, preflightReturnToStable } from "./isolated/migrations.mjs";
import { helmValuesOverlay } from "./isolated/selfhost.mjs";
import { createFileStore } from "./isolated/store.mjs";
import { readWorkflowTriggers, workflowsTriggeredByRefPush } from "./isolated/triggers.mjs";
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

function resolveSourceRef(ref) {
  if (ref.startsWith("-") || /\s|\.\.|@\{|[~^:\\\x00]/.test(ref)) {
    throw new Error("Invalid source ref: use a branch or ref name without revision operators.");
  }
  let sha;
  try {
    sha = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    }).trim();
  } catch {
    throw new Error(`Could not resolve source ref ${JSON.stringify(ref)} to a commit.`);
  }
  if (!isSourceSha(sha)) throw new Error("Source ref did not resolve to a full 40-hex commit SHA.");
  return sha;
}

function plan({ version, sha, ref, stable }) {
  const problems = [];
  let sourceSha = null;
  if ((sha === undefined) === (ref === undefined)) problems.push("Specify exactly one of --sha or --ref.");
  if (sha !== undefined) {
    if (!/^[a-fA-F0-9]{40}$/.test(sha)) problems.push("--sha must be 40 hex characters.");
    else sourceSha = sha.toLowerCase();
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
  if (tag !== null) {
    try {
      const triggers = readWorkflowTriggers(join(root, ".github/workflows"));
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
    successor: ordering.successor, workflows, note, problems };
}

function readManifest(file) {
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const { ok, problems } = validateManifest(manifest);
  if (!ok) throw new Error(`Invalid isolated release manifest:\n- ${problems.join("\n- ")}`);
  return manifest;
}

function within(directory, file) {
  const rel = relative(directory, file);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function verify({ manifest: file, artifacts }) {
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const validation = validateManifest(manifest);
  if (!validation.ok) return validation;
  const directory = realpathSync(artifacts);
  if (!statSync(directory).isDirectory()) throw new Error("--artifacts must be a directory.");
  const escaped = [];
  const result = await verifyInventory(manifest, ({ id }) => {
    try {
      const candidate = resolve(directory, id);
      if (within(directory, candidate)) {
        const resolved = realpathSync(candidate);
        if (within(directory, resolved)) {
          if (!statSync(resolved).isFile()) throw new Error("Expected a regular artifact file.");
          return readFileSync(resolved);
        }
      }
      escaped.push(`Artifact path escapes --artifacts: ${id}.`);
      throw new Error("Artifact path escapes --artifacts.");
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
  return { ...result, problems: [...result.problems, ...escaped], manifestDigest: manifestDigest(manifest), groups };
}

function rehearsalRelease(version, sourceSha, stableVersion) {
  const objects = new Map();
  const components = requiredComponentIds().map((id) => {
    if (componentGroup(id) === "runtime") return { id, pin: "1.0.0" };
    const bytes = Buffer.from(`Synthetic ${id} for ${version} at ${sourceSha}\n`);
    objects.set(id, bytes);
    return { id, version, sourceSha, digest: digestBytes(bytes) };
  });
  return { manifest: buildManifest({ version, sourceSha, components }), objects, stableVersions: [stableVersion] };
}

function prepareStore(directory) {
  try {
    if (!lstatSync(directory).isDirectory() || readdirSync(directory).length !== 0) {
      throw new Error("--store must be an empty or new directory.");
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    mkdirSync(directory, { recursive: true });
  }
}

export async function rehearse({ storeDirectory, now = new Date().toISOString() } = {}) {
  const directory = storeDirectory ?? mkdtempSync(join(tmpdir(), "isolated-rehearsal-"));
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
    const approval = { requestedBy: "operator-a", approvedBy: "operator-b", reason: "Local rehearsal" };
    const store = createFileStore(directory);
    const first = rehearsalRelease(firstVersion, "a".repeat(40), stable);
    const second = rehearsalRelease(secondVersion, "b".repeat(40), stable);
    const assign = (deploymentId, version) => assignRelease(store, { deploymentId, version, approval, now });
    const returnStable = (deploymentId, migrationPreflight) => returnToStable(store, {
      deploymentId, stableVersion: successor, migrationPreflight, approval, now,
    });
    const expectActive = (deploymentId, type, version) => {
      const active = resolveDeployment(store, deploymentId);
      assert.equal(active.type, type, `${deploymentId}: unexpected release type.`);
      assert.equal(active.version, version, `${deploymentId}: unexpected release version.`);
      if (type === "stable") assert.deepEqual(active.defaults, defaults, `${deploymentId}: stable defaults changed.`);
      else assert.equal(active.manifestDigest, manifestDigest(version === firstVersion ? first.manifest : second.manifest));
    };
    const stableBytes = JSON.stringify(defaults, null, 2) + "\n";
    const stableFingerprint = digestBytes(stableBytes);
    let controlFingerprint;
    const unchanged = () => {
      assert.equal(store.stableFingerprint(), stableFingerprint, "Stable defaults bytes changed.");
      assert.equal(store.fingerprintDeployment(control), controlFingerprint, "Control deployment bytes changed.");
      expectActive(control, "stable", stable);
    };
    const expectSelect = (version, value) => assert.equal(isSelectable(store, version), value, `Unexpected selectability for ${version}.`);
    const journal = [{ idx: 1, tag: "0001_rehearsal", when: 1 }];
    const historyCheck = (stableHistory) => compareMigrationJournals({ isolated: journal, stable: stableHistory });
    const steps = [];
    const actions = [
      ["seed stable defaults and three deployments", () => {
        prepareStore(directory);
        writeFileSync(join(directory, "stable.json"), stableBytes, { flag: "wx" });
        for (const [id, kind] of [[managed, "managed"], [self, "self-deployed"], [control, "managed"]]) {
          registerDeployment(store, { id, kind, runningVersion: stable });
          expectActive(id, "stable", stable);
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
        expectSelect(firstVersion, false);
        await assert.rejects(assign(managed, firstVersion), { code: "not_selectable" });
        assert.equal(store.fingerprintDeployment(managed), before);
        expectActive(self, "stable", stable);
      }],
      ["complete first local publication", async () => {
        const result = await publishRelease(store, first);
        assert.deepEqual(result.objects, { created: first.objects.size - 1, reused: 1 });
        assert.equal(result.manifestDigest, manifestDigest(first.manifest));
        expectSelect(firstVersion, true);
        expectActive(managed, "stable", stable);
        expectActive(self, "stable", stable);
      }],
      ["opt in managed deployment only", async () => {
        const before = store.fingerprintDeployment(self);
        await assign(managed, firstVersion);
        expectActive(managed, "isolated", firstVersion);
        expectActive(self, "stable", stable);
        assert.equal(store.fingerprintDeployment(self), before);
      }],
      ["opt in self-deployed deployment", async () => {
        const before = store.fingerprintDeployment(managed);
        await assign(self, firstVersion);
        expectActive(self, "isolated", firstVersion);
        expectActive(managed, "isolated", firstVersion);
        assert.equal(store.fingerprintDeployment(managed), before);
      }],
      ["complete second local publication", async () => {
        const result = await publishRelease(store, second);
        assert.equal(result.manifestDigest, manifestDigest(second.manifest));
        expectSelect(secondVersion, true);
        expectActive(managed, "isolated", firstVersion);
        expectActive(self, "isolated", firstVersion);
      }],
      ["upgrade managed deployment to the second isolated release", async () => {
        const before = store.readDeployment(managed).active;
        const updated = await assign(managed, secondVersion);
        assert.deepEqual(updated.lastKnownGood, before);
        expectActive(managed, "isolated", secondVersion);
        expectActive(self, "isolated", firstVersion);
      }],
      ["roll back managed deployment to the first isolated release", async () => {
        const before = store.fingerprintDeployment(self);
        const updated = await rollbackDeployment(store, { deploymentId: managed, approval, now });
        assert.equal(updated.history.at(-1).action, "rollback");
        expectActive(managed, "isolated", firstVersion);
        expectActive(self, "isolated", firstVersion);
        assert.equal(store.fingerprintDeployment(self), before);
      }],
      ["refuse stable return with an isolated-ahead migration history", () => {
        const result = historyCheck([]);
        assert.equal(result.state, "isolated-ahead");
        for (const id of [managed, self]) {
          const before = store.fingerprintDeployment(id);
          assert.throws(() => returnStable(id, result), { code: "migration_history" });
          assert.equal(store.fingerprintDeployment(id), before);
          expectActive(id, "isolated", firstVersion);
        }
      }],
      ["return both deployments to the stable successor", () => {
        const result = historyCheck(journal);
        assert.equal(result.state, "identical");
        for (const id of [managed, self]) {
          const previous = store.readDeployment(id).active;
          const updated = returnStable(id, result);
          assert.equal(updated.history.at(-1).action, "return");
          assert.deepEqual(updated.lastKnownGood, previous);
          expectActive(id, "stable", successor);
          unchanged();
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
          unchanged();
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
    for (const problem of result.problems ?? []) console.error(`- ${problem}`);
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
      if (!result.ok) return;
      console.log(`Version: ${result.version}\nTag: ${result.tag}\nSource SHA: ${result.sourceSha}`);
      if (result.note) console.log(result.note);
      console.log(`Current stable: ${result.currentStable}\nSuccessor: ${result.successor}`);
      console.log("workflows started by this ref: none");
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
    report(result, options, () => console.log(`Migration preflight: ${result.state}`));
  } else {
    const result = await rehearse({ storeDirectory: options.store });
    report(result, options, () => {
      for (const { name, ok, detail } of result.steps) {
        if (ok) console.log(`ok  ${name}`);
        else console.error(`FAIL  ${name}: ${detail}`);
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
