const { mkdirSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");

module.exports = function beforePack(context) {
  const file = join(context.packager.info.appDir, "electron", "generated", "openwork-build-info.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ buildEpoch: new Date().toISOString() })}\n`, "utf8");
};
