#!/usr/bin/env node
import { verifyMacDmgManifest } from "./publish-electron-assets.mjs";

const [manifest, ...dmgs] = process.argv.slice(2);
if (!manifest || dmgs.length === 0) {
  console.error("Usage: node scripts/release/verify-macos-dmg-manifest.mjs <manifest> <dmg> [...]");
  process.exit(2);
}
await verifyMacDmgManifest(manifest, dmgs);
