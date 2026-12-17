import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const argument = process.argv[2];
if (!argument || process.argv.length !== 3) {
  console.error("Usage: node evals/scripts/question-ux-film.mjs <capture-directory>");
  process.exit(1);
}
const directory = resolve(argument);
const { frames, stoppedAt } = JSON.parse(await readFile(join(directory, "capture.json"), "utf8"));
if (!Array.isArray(frames) || frames.length === 0 || !Number.isFinite(stoppedAt)
  || frames.some(frame => !/^frames\/\d+\.jpg$/.test(frame?.file) || !Number.isFinite(frame.timestamp))) {
  throw new Error("Capture has no usable frames or stop timestamp.");
}

const entry = frame => `file '${frame.file}'\noption framerate 1000`;
const entries = frames.map((frame, index) => {
  const end = frames[index + 1]?.timestamp ?? stoppedAt / 1000;
  return `${entry(frame)}\nduration ${Math.max(0.001, end - frame.timestamp).toFixed(4)}`;
});
entries.push(entry(frames.at(-1)));
const manifest = join(directory, "question-ux.ffconcat");
const output = join(directory, "question-ux.mp4");
await writeFile(manifest, `ffconcat version 1.0\n${entries.join("\n")}\n`, { flag: "wx" });
try {
  await promisify(execFile)("/opt/homebrew/bin/ffmpeg", [
    "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", manifest,
    "-vf", "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=tv", "-c:v", "libx264", "-pix_fmt", "yuv420p",
    "-color_range", "tv", "-movflags", "+faststart", output,
  ], { timeout: 120_000 });
  console.log(output);
} finally {
  await rm(manifest, { force: true });
}
