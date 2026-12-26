import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";

function octal(value: number, width: number): string {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function tarHeader(name: string, size: number, mode: number): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, "utf8");
  header.write(octal(mode, 8), 100, 8, "ascii");
  header.write(octal(0, 8), 108, 8, "ascii");
  header.write(octal(0, 8), 116, 8, "ascii");
  header.write(octal(size, 12), 124, 12, "ascii");
  header.write(octal(0, 12), 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write("0", 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i] ?? 0;
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
  return header;
}

type PackedEntry = { rel: string; full: string; mode: number };

function collectFiles(root: string, dir: string, out: PackedEntry[]): void {
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    const info = statSync(full);
    if (info.isDirectory()) collectFiles(root, full, out);
    else if (info.isFile()) out.push({ rel: relative(root, full).split("\\").join("/"), full, mode: (info.mode & 0o111) ? 0o755 : 0o644 });
  }
}

export function buildCliTarGz(cliRoot: string, nativeModules: { name: string; root: string }[] = []): Buffer {
  const files: PackedEntry[] = [{ rel: "package.json", full: join(cliRoot, "package.json"), mode: 0o644 }];
  collectFiles(cliRoot, join(cliRoot, "bin"), files);
  collectFiles(cliRoot, join(cliRoot, "src"), files);
  for (const { name, root } of nativeModules) {
    const entries: PackedEntry[] = [];
    collectFiles(root, root, entries);
    for (const entry of entries) files.push({ ...entry, rel: `node_modules/${name}/${entry.rel}` });
  }
  const chunks: Buffer[] = [];
  for (const file of files) {
    if (Buffer.byteLength(file.rel) > 100) throw new Error(`Archive path too long: ${file.rel}`);
    const content = readFileSync(file.full);
    chunks.push(tarHeader(file.rel, content.length, file.mode));
    chunks.push(content);
    const pad = (512 - (content.length % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}
