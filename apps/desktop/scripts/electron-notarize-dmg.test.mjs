import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { parseManifest, mergeManifests, verifyMacDmgManifest } from "../../../scripts/release/publish-electron-assets.mjs";

const require = createRequire(import.meta.url);
const hook = require("./electron-notarize-dmg.cjs");
const { runWithRetry } = require("./electron-after-sign.cjs");
const builder = createRequire(require.resolve("electron-builder/package.json"));
const appBuilder = createRequire(builder.resolve("app-builder-lib/package.json"));
const { Arch, Packager, Platform } = builder("app-builder-lib");
const { AsyncEventEmitter } = appBuilder("./out/util/asyncEventEmitter.js");
const { getConfig } = appBuilder("./out/util/config/config.js");
const { getPublishConfigs } = appBuilder("./out/publish/PublishManager.js");
const { createUpdateInfoTasks, writeUpdateInfoFiles } = appBuilder("./out/publish/updateInfoBuilder.js");
const { buildBlockMap } = appBuilder("./out/targets/blockmap/blockmap.js");
const dmgBuilder = createRequire(appBuilder.resolve("dmg-builder/package.json"));
const { DmgTarget } = dmgBuilder("./out/dmg.js");
const dmgUtil = dmgBuilder("./out/dmgUtil.js");
const macSign = appBuilder("./out/codeSign/macCodeSign.js");

const credentials = {
  MACOS_NOTARIZE: "true", APPLE_API_KEY_PATH: "fixture.p8", APPLE_API_KEY: "fixture-key", APPLE_API_ISSUER: "fixture-issuer",
};
const identity = { name: "Developer ID Application: Fixture", hash: "fixture-hash" };
const keychainFile = "fixture.keychain";
const sha512 = (bytes) => createHash("sha512").update(bytes).digest("base64");

function fixture(t, environment = credentials, {
  notaryStatus = "Accepted", stapleStatus = () => 0, validate = () => {}, qualifier, identities,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "desktop-dmg-notarization-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const original = Buffer.alloc(40_000, 123);
  const ticket = Buffer.from("notarization ticket");
  let attempts = 0;
  let initialInfo;
  const calls = [];
  const published = [];
  t.mock.method(dmgUtil, "customizeDmg", ({ artifactPath }) => {
    writeFileSync(artifactPath, original);
    return true;
  });
  if (identities) {
    t.mock.method(appBuilder("builder-util"), "exec", async (command, args) => {
      assert.equal(command, "/usr/bin/security");
      assert.equal(args[0], "find-identity");
      assert.equal(args.at(-1), keychainFile);
      return identities.map(({ hash, name }, i) => `${i + 1}) ${hash} "${name}"`).join("\n");
    });
  } else {
    t.mock.method(macSign, "findIdentity", async (...args) => {
      assert.deepEqual(args, ["Developer ID Application", undefined, keychainFile]);
      return identity;
    });
  }
  const emitter = new AsyncEventEmitter();
  const info = Object.create(Packager.prototype, { eventEmitter: { value: emitter } });
  const options = {
    environment,
    runCommand(command, args) {
      calls.push([command, ...args]);
      if (args[1] === "validate") validate();
    },
    spawnNotary(command, args) {
      calls.push([command, ...args]);
      return { status: 0, stdout: JSON.stringify({ status: notaryStatus }) };
    },
    report() {},
    runRetry(command, args, attemptsLimit) {
      assert.equal(attemptsLimit, 5);
      return runWithRetry(command, args, attemptsLimit, 0, { spawn(binary, argv) {
        calls.push([binary, ...argv]);
        const status = stapleStatus(++attempts);
        if (status === 0) appendFileSync(argv[2], ticket);
        return { status };
      } });
    },
  };
  emitter.on("artifactBuildCompleted", (event) => {
    if (event.file.endsWith(".dmg.blockmap")) initialInfo = { ...event.updateInfo };
    return hook(event, options);
  }, "user");

  async function build(channel = "latest", arch = "arm64", writeUpdateInfo) {
    const outDir = mkdtempSync(join(root, `${channel}-${arch}-`));
    const prefix = channel === "latest" ? "openwork" : `openwork-${channel}`;
    const asset = `${prefix}-mac-${arch}-1.2.3.dmg`;
    const packager = {
      info,
      config: { dmg: { icon: null, backgroundColor: "white", writeUpdateInfo } },
      appInfo: { version: "1.2.3", productFilename: "OpenWork" },
      platform: Platform.MAC,
      platformSpecificBuildOptions: { identity: qualifier },
      packagerOptions: {},
      codeSigningInfo: { value: Promise.resolve({ keychainFile }) },
      expandArtifactNamePattern: () => asset,
      computeSafeArtifactName: (name) => name,
      getResource: async () => null,
      resourceList: Promise.resolve([]),
    };
    const target = new DmgTarget(packager, outDir);
    const tasks = [];
    const start = published.length;
    const onArtifact = async (event) => {
      published.push(event.file);
      if (event.file.endsWith(".dmg.blockmap") && environment.MACOS_NOTARIZE === "true") {
        const blockmap = JSON.parse(gunzipSync(readFileSync(event.file)));
        assert.equal(blockmap.files[0].sizes.reduce((sum, size) => sum + size, 0), original.length + ticket.length);
      }
      if (event.isWriteUpdateInfo) {
        tasks.push(...await createUpdateInfoTasks(event, [{ provider: "github", channel }]));
      }
    };
    info.onArtifactCreated(onArtifact);
    try {
      await target.build("fixture.app", Arch[arch]);
      await writeUpdateInfoFiles(tasks, info);
    } finally {
      emitter.off("artifactCreated", onArtifact);
    }
    return { file: join(outDir, asset), manifest: join(outDir, `${channel}-mac.yml`), published: published.slice(start), initialInfo };
  }
  return { build, calls, original, ticket, published };
}

test("DMG stapling retries CloudKit status 65 and updates the real builder metadata for every release build", async (t) => {
  const f = fixture(t, credentials, { stapleStatus: (attempt) => attempt === 1 ? 65 : 0 });
  for (const channel of ["latest", "enterprise", "cloud"]) {
    const manifests = [];
    const expected = [];
    for (const arch of ["arm64", "x64"]) {
      const start = f.calls.length;
      const { file, manifest, published, initialInfo } = await f.build(channel, arch);
      const [sign, verify, submit, ...stapler] = f.calls.slice(start);
      assert.deepEqual(sign, ["codesign", "--force", "--sign", identity.hash, "--timestamp", "--keychain", keychainFile, file]);
      assert.deepEqual(verify, ["codesign", "--verify", "--verbose=2", file]);
      assert.deepEqual(submit, ["xcrun", "notarytool", "submit", file, "--wait", "--output-format", "json",
        "--key", credentials.APPLE_API_KEY_PATH, "--key-id", credentials.APPLE_API_KEY, "--issuer", credentials.APPLE_API_ISSUER]);
      const staple = ["xcrun", "stapler", "staple", file];
      assert.deepEqual(stapler, [...(start === 0 ? [staple] : []), staple, ["xcrun", "stapler", "validate", file]]);

      const blockmap = `${file}.blockmap`;
      assert.deepEqual(published, [blockmap, file, manifest]);
      const bytes = readFileSync(file);
      assert.deepEqual(bytes, Buffer.concat([f.original, f.ticket]));
      const entry = { url: basename(file), sha512: sha512(bytes), size: bytes.length };
      assert.deepEqual(parseManifest(manifest).files, [entry]);
      assert.notEqual(initialInfo.sha512, entry.sha512);
      assert.notEqual(initialInfo.size, entry.size);
      const decoded = JSON.parse(gunzipSync(readFileSync(blockmap)));
      assert.equal(decoded.files[0].sizes.reduce((sum, size) => sum + size, 0), bytes.length);
      await buildBlockMap(file, "gzip", `${blockmap}.expected`);
      assert.deepEqual(readFileSync(blockmap), readFileSync(`${blockmap}.expected`));
      manifests.push(manifest);
      expected.push(entry);
    }
    assert.deepEqual(mergeManifests(`${channel}-mac.yml`, manifests).files, expected);
  }
});

const desktopDir = fileURLToPath(new URL("../", import.meta.url));

for (const [filename, channel] of [
  ["electron-builder.yml", undefined],
  ["electron-builder.cloud.yml", "cloud"],
  ["electron-builder.enterprise.yml", "enterprise"],
]) {
  test(`${filename} writes ${channel ?? "latest"} manifests at the output root for each release target`, async (t) => {
    const config = await getConfig(desktopDir, filename);
    assert.equal(config.publish.length, 1);
    assert.equal(config.publish[0].provider, "github");
    assert.equal(config.publish[0].channel, channel);
    assert.equal(config.directories.output, "dist-electron");

    const root = mkdtempSync(join(tmpdir(), "desktop-updater-manifests-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const feed = channel ?? "latest";
    for (const [platform, extensions, suffixes] of [
      [Platform.MAC, ["zip", "dmg"], ["-mac", "-mac"]],
      [Platform.WINDOWS, ["exe"], ["", ""]],
      [Platform.LINUX, ["AppImage"], ["-linux", "-linux-arm64"]],
    ]) {
      const info = { config, appInfo: { version: "1.2.3" }, emitArtifactCreated() {} };
      const packager = {
        info,
        config,
        appInfo: info.appInfo,
        platform,
        platformSpecificBuildOptions: config[platform.buildConfigurationKey],
        expandMacro: (value) => value,
        getResource: async () => null,
      };
      for (const [index, arch] of [Arch.x64, Arch.arm64].entries()) {
        const outDir = join(root, `${platform.name}-${Arch[arch]}`, config.directories.output);
        mkdirSync(outDir, { recursive: true });
        const target = { outDir, options: platform === Platform.WINDOWS ? config.nsis : undefined };
        const publishers = await getPublishConfigs(packager, target.options, arch, false);
        const tasks = [];
        const assets = [];
        for (const extension of extensions) {
          const bytes = Buffer.from(`fixture ${extension} ${Arch[arch]}`);
          const file = join(outDir, `installer.${extension}`);
          writeFileSync(file, bytes);
          assets.push(file);
          const updateInfo = { sha512: sha512(bytes), size: bytes.length };
          tasks.push(...await createUpdateInfoTasks({ file, target, arch, packager, updateInfo }, publishers));
        }
        await writeUpdateInfoFiles(tasks, info);
        const manifest = `${feed}${suffixes[index]}.yml`;
        assert.deepEqual(readdirSync(outDir).sort(), [...assets.map((file) => basename(file)), manifest].sort());
        const manifestPath = join(outDir, manifest);
        assert.deepEqual(parseManifest(manifestPath).files.map(({ url }) => url), assets.map((file) => basename(file)));
        if (platform === Platform.MAC) await verifyMacDmgManifest(manifestPath, assets.filter((file) => file.endsWith(".dmg")));
      }
    }
  });
}

test("both demo configurations retain the public publisher", async () => {
  const publicConfig = await getConfig(desktopDir, "electron-builder.yml");
  for (const demo of ["demo-a", "demo-b"]) {
    const config = await getConfig(desktopDir, `electron-builder.${demo}.yml`);
    assert.deepEqual(config.publish, publicConfig.publish);
  }
});

test("unsigned local builds leave the DMG and its original updater metadata untouched", async (t) => {
  const f = fixture(t, {});
  const { file, manifest, initialInfo } = await f.build();
  assert.deepEqual(f.calls, []);
  assert.deepEqual(readFileSync(file), f.original);
  assert.deepEqual(parseManifest(manifest).files, [{ url: basename(file), ...initialInfo }]);
});

test("notarization also runs for a DMG-only build with updater metadata disabled", async (t) => {
  const f = fixture(t);
  const { file, published } = await f.build("latest", "arm64", false);
  assert.deepEqual(published, [file]);
  assert.deepEqual(readFileSync(file), Buffer.concat([f.original, f.ticket]));
  assert.deepEqual(f.calls.at(-1), ["xcrun", "stapler", "validate", file]);
});

for (const [name, environment, settings, error, expectedOperations] of [
  ["required credentials are absent", { MACOS_NOTARIZE: "true", CI: "true" }, {}, /APPLE_API_KEY_PATH is required/, []],
  ["the signing identity is unavailable", credentials, {}, /Developer ID Application identity is required/, []],
  ["Apple rejects the submission", credentials, { notaryStatus: "Invalid" }, /not Accepted/, ["--force", "--verify", "notarytool"]],
  ["the ticket is still unavailable after five attempts", credentials, { stapleStatus: () => 65 }, /status 65 after 5 attempts/,
    ["--force", "--verify", "notarytool", ...Array(5).fill("stapler")]],
  ["stapler validation fails", credentials, { validate: () => { throw new Error("invalid ticket"); } }, /invalid ticket/,
    ["--force", "--verify", "notarytool", "stapler", "stapler"]],
]) {
  test(`notarized builds fail closed when ${name}`, async (t) => {
    const f = fixture(t, environment, settings);
    if (name === "the signing identity is unavailable") macSign.findIdentity.mock.mockImplementation(async () => null);
    await assert.rejects(f.build(), error);
    assert.deepEqual(f.published, []);
    assert.deepEqual(f.calls.map(([, operation]) => operation), expectedOperations);
  });
}

test("explicitly disabling mac.identity refuses notarization without looking up an identity", async (t) => {
  const f = fixture(t, credentials, { qualifier: null });
  await assert.rejects(f.build(), /mac\.identity is null \(signing explicitly disabled\)/);
  assert.equal(macSign.findIdentity.mock.callCount(), 0);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.published, []);
});

for (const [name, qualifier, cscName] of [
  ["explicit mac.identity takes precedence over CSC_NAME", "Fixture", "Other"],
  ["CSC_NAME is used when mac.identity is unset", undefined, "Fixture"],
]) {
  test(name, async (t) => {
    const previous = process.env.CSC_NAME;
    process.env.CSC_NAME = cscName;
    t.after(() => {
      if (previous === undefined) delete process.env.CSC_NAME;
      else process.env.CSC_NAME = previous;
    });
    const f = fixture(t, credentials, {
      qualifier, identities: [{ name: "Developer ID Application: Other", hash: "other-hash" }, identity],
    });
    const { file } = await f.build();
    assert.deepEqual(f.calls[0], ["codesign", "--force", "--sign", identity.hash, "--timestamp", "--keychain", keychainFile, file]);
  });
}

for (const name of ["Developer ID Installer: Fixture", "Fixture self-signed"]) {
  test(`notarization refuses ${name} before signing or publication`, async (t) => {
    const f = fixture(t, credentials, { qualifier: "Fixture", identities: [{ name, hash: "wrong-hash" }] });
    await assert.rejects(f.build(), /Developer ID Application identity is required/);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.published, []);
  });
}
