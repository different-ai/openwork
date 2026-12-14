import {
  CONFIG_ARCHIVE_ASSETS_PREFIX,
  CONFIG_ARCHIVE_BLOB_ENTRY,
  CONFIG_BLOB_MAX_BYTES,
  CONFIG_SKILL_FILE_MAX_BYTES,
  collectConfigSkillFileRefs,
  type ConfigBlob,
  type ConfigBlobSource,
  type ConfigSkillFileRef,
} from "@openwork/types/den/config-blobs";
import { checkImportFile } from "./config-blobs-model";

const CRC_TABLE = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  CRC_TABLE[index] = value >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export type ConfigArchiveEntry = {
  name: string;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  externalAttributes: number;
  localOffset: number;
};

export type ConfigArchiveHandle = {
  file: Blob;
  refs: ConfigSkillFileRef[];
  entriesByHash: Map<string, ConfigArchiveEntry>;
  totalBytes: number;
};

export type ConfigArchiveInspectResult =
  | {
    ok: true;
    blob: ConfigBlob;
    areaCount: number;
    source: ConfigBlobSource | null;
    exportedAt: string | null;
    archive: ConfigArchiveHandle;
  }
  | { ok: false; message: string };

export function isZipMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  return bytes[0] === 0x50 && bytes[1] === 0x4b && (
    (bytes[2] === 0x03 && bytes[3] === 0x04)
    || (bytes[2] === 0x05 && bytes[3] === 0x06)
  );
}

async function readSlice(file: Blob, start: number, end: number): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}

function isSymlink(entry: ConfigArchiveEntry): boolean {
  return ((entry.externalAttributes >>> 16) & 0o170000) === 0o120000;
}

async function readCentralDirectory(file: Blob): Promise<ConfigArchiveEntry[]> {
  const minimum = 22;
  if (file.size < minimum) throw new Error("This file is not a valid ZIP archive.");
  const tailStart = Math.max(0, file.size - minimum - 0xffff);
  const tail = await readSlice(file, tailStart, file.size);
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  let end = -1;
  for (let index = tail.byteLength - minimum; index >= 0; index -= 1) {
    if (tailView.getUint32(index, true) === 0x06054b50) {
      end = index;
      break;
    }
  }
  if (end < 0) throw new Error("This file is not a valid ZIP archive.");
  if (tailView.getUint16(end + 4, true) !== 0 || tailView.getUint16(end + 6, true) !== 0) {
    throw new Error("Split ZIP archives are not supported.");
  }
  const count = tailView.getUint16(end + 10, true);
  const directorySize = tailView.getUint32(end + 12, true);
  const directoryOffset = tailView.getUint32(end + 16, true);
  if (count === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new Error("ZIP64 archives are not supported.");
  }
  if (directoryOffset + directorySize > file.size) {
    throw new Error("This ZIP archive is damaged.");
  }

  const directory = await readSlice(file, directoryOffset, directoryOffset + directorySize);
  const view = new DataView(directory.buffer, directory.byteOffset, directory.byteLength);
  const decoder = new TextDecoder("utf-8");
  const entries: ConfigArchiveEntry[] = [];
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > directory.byteLength || view.getUint32(offset, true) !== 0x02014b50) {
      throw new Error("This ZIP archive is damaged.");
    }
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    if (offset + 46 + nameLength + extraLength + commentLength > directory.byteLength) {
      throw new Error("This ZIP archive is damaged.");
    }
    const name = decoder.decode(directory.subarray(offset + 46, offset + 46 + nameLength)).replaceAll("\\", "/");
    entries.push({
      name,
      flags: view.getUint16(offset + 8, true),
      method: view.getUint16(offset + 10, true),
      crc: view.getUint32(offset + 16, true),
      compressedSize: view.getUint32(offset + 20, true),
      size: view.getUint32(offset + 24, true),
      externalAttributes: view.getUint32(offset + 38, true),
      localOffset: view.getUint32(offset + 42, true),
    });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRawBounded(compressed: Uint8Array, expectedSize: number, entryName: string): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(compressed)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > expectedSize) {
        await reader.cancel();
        throw new Error(`${entryName} in this config archive is damaged.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return out;
}

function checkEntryBounds(entry: ConfigArchiveEntry, maxBytes: number): void {
  if (entry.size > maxBytes) {
    throw new Error(`${entry.name} in this config archive exceeds the size limit.`);
  }
  const maxCompressed = entry.method === 0
    ? entry.size
    : entry.size + 65_536 + Math.ceil(entry.size * 0.05);
  if (entry.compressedSize > maxCompressed || entry.compressedSize > maxBytes + 65_536) {
    throw new Error(`${entry.name} in this config archive has an invalid compressed size.`);
  }
}

async function readEntryBytes(file: Blob, entry: ConfigArchiveEntry, maxBytes: number): Promise<Uint8Array> {
  if (entry.flags & 1) throw new Error("Encrypted ZIP archives are not supported.");
  if (isSymlink(entry)) throw new Error(`${entry.name} is a symbolic link; config archives hold files only.`);
  checkEntryBounds(entry, maxBytes);
  if (entry.localOffset + 30 > file.size) throw new Error("This ZIP archive is damaged.");
  const header = await readSlice(file, entry.localOffset, entry.localOffset + 30);
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) throw new Error("This ZIP archive is damaged.");
  const dataStart = entry.localOffset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > file.size) throw new Error("This ZIP archive is damaged.");
  const raw = await readSlice(file, dataStart, dataEnd);

  let contents: Uint8Array;
  if (entry.method === 0) contents = raw;
  else if (entry.method === 8) contents = await inflateRawBounded(raw, entry.size, entry.name);
  else throw new Error(`${entry.name} uses an unsupported compression method.`);

  if (contents.byteLength !== entry.size || crc32(contents) !== entry.crc) {
    throw new Error(`${entry.name} in this config archive is damaged.`);
  }
  return contents;
}

async function sha256HexBrowser(bytes: Uint8Array): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("This browser context cannot verify SHA-256 checksums. Open Den over HTTPS or localhost.");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function inspectConfigArchive(file: Blob): Promise<ConfigArchiveInspectResult> {
  let entries: ConfigArchiveEntry[];
  try {
    entries = await readCentralDirectory(file);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "This file isn't a valid OpenWork config archive." };
  }

  const blobEntry = entries.find((entry) => entry.name === CONFIG_ARCHIVE_BLOB_ENTRY);
  if (!blobEntry) {
    return { ok: false, message: "This ZIP archive isn't an OpenWork config export (missing blob.json)." };
  }
  if (blobEntry.size > CONFIG_BLOB_MAX_BYTES) {
    return { ok: false, message: `blob.json in this archive is larger than ${Math.round(CONFIG_BLOB_MAX_BYTES / (1024 * 1024))} MB.` };
  }

  let blobText: string;
  try {
    const blobBytes = await readEntryBytes(file, blobEntry, CONFIG_BLOB_MAX_BYTES);
    blobText = new TextDecoder("utf-8", { fatal: true }).decode(blobBytes);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Couldn't read blob.json from this config archive." };
  }

  const checked = checkImportFile(blobText, blobEntry.size);
  if (!checked.ok) return checked;

  const collected = collectConfigSkillFileRefs(checked.blob);
  if (collected.conflict) return { ok: false, message: collected.conflict };

  const entriesByHash = new Map<string, ConfigArchiveEntry>();
  for (const entry of entries) {
    if (!entry.name.startsWith(CONFIG_ARCHIVE_ASSETS_PREFIX)) continue;
    const hash = entry.name.slice(CONFIG_ARCHIVE_ASSETS_PREFIX.length);
    if (!/^[a-f0-9]{64}$/.test(hash)) continue;
    if (entriesByHash.has(hash)) {
      return { ok: false, message: `This config archive has duplicate entries for skill file ${hash.slice(0, 12)}.` };
    }
    entriesByHash.set(hash, entry);
  }

  let uniqueBytes = 0;
  for (const ref of collected.refs) {
    const entry = entriesByHash.get(ref.sha256);
    if (!entry) {
      return { ok: false, message: `This config archive is incomplete: missing skill supporting file ${ref.sha256.slice(0, 12)}. Export it again.` };
    }
    if (entry.flags & 1) return { ok: false, message: "Encrypted ZIP archives are not supported." };
    if (isSymlink(entry)) return { ok: false, message: `${entry.name} is a symbolic link; config archives hold files only.` };
    if (entry.size > CONFIG_SKILL_FILE_MAX_BYTES) {
      return { ok: false, message: `A skill supporting file in this archive exceeds ${Math.round(CONFIG_SKILL_FILE_MAX_BYTES / (1024 * 1024))} MiB.` };
    }
    if (entry.size !== ref.size) {
      return { ok: false, message: `Skill supporting file ${ref.sha256.slice(0, 12)} has an unexpected size in this archive. Export it again.` };
    }
    try {
      checkEntryBounds(entry, CONFIG_SKILL_FILE_MAX_BYTES);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "This config archive is damaged." };
    }
    uniqueBytes += ref.size;
  }

  return {
    ok: true,
    blob: checked.blob,
    areaCount: checked.areaCount,
    source: checked.source,
    exportedAt: checked.exportedAt,
    archive: {
      file,
      refs: collected.refs,
      entriesByHash,
      totalBytes: uniqueBytes,
    },
  };
}

export async function readConfigArchiveAsset(archive: ConfigArchiveHandle, ref: ConfigSkillFileRef): Promise<Uint8Array> {
  const entry = archive.entriesByHash.get(ref.sha256);
  if (!entry) {
    throw new Error(`This config archive is missing skill supporting file ${ref.sha256.slice(0, 12)}.`);
  }
  const bytes = await readEntryBytes(archive.file, entry, CONFIG_SKILL_FILE_MAX_BYTES);
  if (bytes.byteLength !== ref.size) {
    throw new Error(`Skill supporting file ${ref.sha256.slice(0, 12)} has an unexpected size.`);
  }
  const actual = await sha256HexBrowser(bytes);
  if (actual !== ref.sha256) {
    throw new Error(`Skill supporting file ${ref.sha256.slice(0, 12)} failed SHA-256 verification. Export the archive again.`);
  }
  return bytes;
}
