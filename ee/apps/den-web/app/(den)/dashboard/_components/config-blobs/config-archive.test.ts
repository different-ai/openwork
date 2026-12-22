import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { inspectConfigArchive, isZipMagic, readConfigArchiveAsset } from "./config-archive";
import { importFileSummary } from "./config-blobs-model";

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: ReadonlyArray<{ name: string; bytes: Uint8Array; deflate?: boolean }>): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const data = entry.deflate ? deflateRawSync(entry.bytes) : Buffer.from(entry.bytes);
    const method = entry.deflate ? 8 : 0;
    const checksum = crc32(entry.bytes);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(1 << 11, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(entry.bytes.byteLength, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(1 << 11, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(entry.bytes.byteLength, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

test("inspectConfigArchive reads blob.json, validates referenced assets, and verifies SHA-256 on extraction", async () => {
  const textBytes = new Uint8Array(Buffer.from("# Synthetic guide\n".repeat(100), "utf8"));
  const binaryBytes = new Uint8Array([0x00, 0x89, 0x50, 0x4e, 0x47, 0xff, 0x10, 0x20]);
  const textHash = sha256(textBytes);
  const binHash = sha256(binaryBytes);

  const blob = {
    format: "openwork.config-blob",
    formatVersion: 1,
    exportedAt: "2026-12-01T00:00:00.000Z",
    source: {
      deployment: "cloud",
      instanceId: "ins_1",
      appVersion: "1.0.0",
      organization: { id: "org_source", slug: "source", name: "Source Org" },
    },
    scope: ["plugins.skills"],
    areas: {
      plugins: {
        skills: {
          specVersion: 1,
          items: [{
            id: "cob_1",
            name: "synthetic-skill",
            spec: {
              type: "skill",
              content: {
                rawSourceText: "---\nname: synthetic-skill\ndescription: Test.\n---\n\nBody.",
                payload: {
                  files: [
                    { path: "references/guide.md", sha256: textHash, size: textBytes.byteLength },
                    { path: "assets/logo.bin", sha256: binHash, size: binaryBytes.byteLength },
                  ],
                },
              },
            },
          }],
        },
      },
    },
  };

  const zipBytes = buildZip([
    { name: "blob.json", bytes: new Uint8Array(Buffer.from(JSON.stringify(blob), "utf8")), deflate: true },
    { name: `assets/${textHash}`, bytes: textBytes, deflate: true },
    { name: `assets/${binHash}`, bytes: binaryBytes },
  ]);
  assert.equal(isZipMagic(zipBytes.subarray(0, 4)), true);

  const inspected = await inspectConfigArchive(new Blob([new Uint8Array(zipBytes)], { type: "application/zip" }));
  assert.equal(inspected.ok, true);
  if (!inspected.ok) return;
  assert.equal(inspected.areaCount, 1);
  assert.equal(inspected.archive.refs.length, 2);
  assert.equal(inspected.archive.totalBytes, textBytes.byteLength + binaryBytes.byteLength);

  const summary = importFileSummary(
    { ...inspected, assetCount: inspected.archive.refs.length, assetBytes: inspected.archive.totalBytes },
    "org_target",
    "en-US",
  );
  assert.match(summary, /1 area, 2 skill files/);

  for (const ref of inspected.archive.refs) {
    const extracted = await readConfigArchiveAsset(inspected.archive, ref);
    assert.deepEqual(extracted, ref.sha256 === textHash ? textBytes : binaryBytes);
  }
});

test("inspectConfigArchive and readConfigArchiveAsset fail clearly on missing or corrupted assets", async () => {
  const realBytes = new Uint8Array(Buffer.from("expected bytes", "utf8"));
  const hash = sha256(realBytes);
  const blobBytes = new Uint8Array(Buffer.from(JSON.stringify({
    format: "openwork.config-blob",
    formatVersion: 1,
    scope: ["plugins.skills"],
    areas: {
      plugins: {
        skills: {
          specVersion: 1,
          items: [{
            id: "cob_1",
            name: "broken-skill",
            spec: {
              type: "skill",
              content: {
                rawSourceText: "---\nname: broken-skill\ndescription: Test.\n---\n\nBody.",
                payload: { files: [{ path: "references/a.txt", sha256: hash, size: realBytes.byteLength }] },
              },
            },
          }],
        },
      },
    },
  }), "utf8"));

  // Missing asset rejected on inspect.
  const missingZip = buildZip([{ name: "blob.json", bytes: blobBytes }]);
  const missingRes = await inspectConfigArchive(new Blob([new Uint8Array(missingZip)]));
  assert.equal(missingRes.ok, false);
  if (!missingRes.ok) assert.match(missingRes.message, /incomplete: missing skill supporting file/);

  // Same-size corrupted asset rejected on SHA-256 check during extraction.
  const tampered = new Uint8Array(Buffer.from("TAMPERED bytes", "utf8"));
  assert.equal(tampered.byteLength, realBytes.byteLength);
  const corruptZip = buildZip([
    { name: "blob.json", bytes: blobBytes },
    { name: `assets/${hash}`, bytes: tampered },
  ]);
  const corruptInspect = await inspectConfigArchive(new Blob([new Uint8Array(corruptZip)]));
  assert.equal(corruptInspect.ok, true);
  if (!corruptInspect.ok) return;
  await assert.rejects(
    () => readConfigArchiveAsset(corruptInspect.archive, corruptInspect.archive.refs[0]!),
    /failed SHA-256 verification/,
  );
});
