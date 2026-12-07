const { createRequire } = require("node:module");
const { notaryCredentials, run, runWithRetry, submitForNotarization } = require("./electron-after-sign.cjs");

// The app-builder-lib/out helpers are internal to Electron Builder 26.18.0
// (pinned by pnpm-lock.yaml); recheck these imports on builder upgrades.
const builderRequire = createRequire(require.resolve("electron-builder/package.json"));
const stapledUpdateInfo = new WeakMap();

async function signDmg(file, packager, runCommand) {
  const { identity: qualifier } = packager.platformSpecificBuildOptions;
  if (qualifier === null) {
    throw new Error("mac.identity is null (signing explicitly disabled); cannot notarize the macOS DMG.");
  }
  const { findIdentity } = builderRequire("app-builder-lib/out/codeSign/macCodeSign.js");
  const { keychainFile } = await packager.codeSigningInfo.value;
  const identity = await findIdentity("Developer ID Application", qualifier, keychainFile);
  if (!identity?.name.startsWith("Developer ID Application:")) {
    throw new Error("A Developer ID Application identity is required to notarize the macOS DMG.");
  }
  // dmg-builder's optional signing is off by default and doesn't explicitly request a timestamp.
  const args = ["--force", "--sign", identity.hash, "--timestamp"];
  if (keychainFile) args.push("--keychain", keychainFile);
  runCommand("codesign", [...args, file]);
  runCommand("codesign", ["--verify", "--verbose=2", file]);
}

async function notarizeDmg(file, packager, {
  environment, runCommand = run, runRetry = runWithRetry, spawnNotary, report,
}) {
  const credentials = notaryCredentials(environment, "DMG");
  await signDmg(file, packager, runCommand);
  submitForNotarization(file, credentials, { spawn: spawnNotary, report, label: "electron-notarize-dmg" });
  // Apple's CloudKit ticket can lag behind notarytool's Accepted response.
  await runRetry("xcrun", ["stapler", "staple", file], 5);
  runCommand("xcrun", ["stapler", "validate", file]);
}

async function artifactBuildCompleted(event, options = {}) {
  const { file, packager, target, updateInfo } = event;
  if (target?.name !== "dmg" || !file) return;
  const environment = options.environment ?? process.env;
  if (environment.MACOS_NOTARIZE !== "true") return;

  // Builder emits the blockmap before the DMG, and only notifies its publisher
  // after this hook returns. Refresh the sidecar before either can be uploaded.
  // DmgTarget reuses the same updateInfo object for the DMG manifest, so update
  // it in place rather than replacing the event property or rewriting YAML.
  if (file.endsWith(".dmg.blockmap")) {
    if (!updateInfo) throw new Error(`Missing updater metadata for ${file}`);
    const dmg = file.slice(0, -".blockmap".length);
    await notarizeDmg(dmg, packager, { ...options, environment });
    const { buildBlockMap } = builderRequire("app-builder-lib/out/targets/blockmap/blockmap.js");
    Object.assign(updateInfo, await buildBlockMap(dmg, "gzip", file));
    stapledUpdateInfo.set(updateInfo, dmg);
  } else if (file.endsWith(".dmg")) {
    if (target.options.writeUpdateInfo === false) {
      await notarizeDmg(file, packager, { ...options, environment });
    } else if (stapledUpdateInfo.get(updateInfo) !== file) {
      throw new Error(`No post-staple updater metadata was generated for ${file}`);
    }
  }
}

module.exports = artifactBuildCompleted;
module.exports.default = artifactBuildCompleted;
