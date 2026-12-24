import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { askMomentsSchema, askReplayModel, askRowLine, askRowSchema, askWording, runAskReplay, summarizeAskReplay, type AskFailure, type AskRow, type AskWording } from "./question-ask-replay/harness.ts";

/**
 * Live replay evals for the question tools' wording: at real moments where an agent asked a question in a past
 * session, what does a real model do under each ref's wording: ask, keep working or just write, and does it explain in
 * prose before it asks. One model call per (moment, ref, run), scored by question-ask-replay/harness.ts.
 *
 *   AI_GATEWAY_API_KEY=… pnpm --dir evals question:ask-replay --moments <moments.json> [--refs origin/dev,worktree]
 *     [--runs 2] [--only ask-64] [--concurrency 4] [--out results.json] [--resume] [--detach]
 *
 * The moments file is local and never committed (real conversations). A ref is a git ref or `worktree`; its
 * openwork-agent-prompt.ts and openwork-agent-questions.ts are copied to evals/results/question-ask-replay/<ref>/ and
 * imported from there. The model is OPENWORK_QUESTION_REPLAY_MODEL (default anthropic/claude-fable-5.2 on the Vercel
 * AI Gateway); OPENWORK_QUESTION_REPLAY_EXTRA_BODY is JSON merged into each request (default: thinking on for
 * Anthropic models on the gateway, `{}` turns it off where the model allows).
 *
 * Prints one line per call and a JSON summary, and writes every answer to --out after each call. --resume skips the
 * calls --out already has; --detach runs in the background and logs to <out>.log. Exits 1 when a call failed, 2 when
 * no model is configured.
 */

const SOURCES = { prompt: "apps/server/src/openwork-agent-prompt.ts", questions: "apps/server/src/opencode-plugins/openwork-agent-questions.ts" };
const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1";
const ANTHROPIC_THINKING = { reasoning: { enabled: true }, providerOptions: { anthropic: { thinking: { type: "adaptive", display: "summarized" } } } };

const evalsDir = dirname(dirname(fileURLToPath(import.meta.url)));
const repoDir = dirname(evalsDir);
const resultsDir = join(evalsDir, "results", "question-ask-replay");

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function loadWording(ref: string): Promise<AskWording> {
  const dir = join(resultsDir, ref.replaceAll(/[^A-Za-z0-9._-]/g, "_"));
  mkdirSync(dir, { recursive: true });
  const load = async (path: string): Promise<unknown> => {
    const source = ref === "worktree" ? readFileSync(join(repoDir, path), "utf8") : execFileSync("git", ["show", `${ref}:${path}`], { cwd: repoDir, encoding: "utf8" });
    const file = join(dir, basename(path));
    writeFileSync(file, source);
    return { ...(await import(pathToFileURL(file).href)) };
  };
  return askWording(ref, { prompt: await load(SOURCES.prompt), questions: await load(SOURCES.questions) });
}

const gatewayKey = process.env.AI_GATEWAY_API_KEY?.trim();
const openaiKey = process.env.OPENAI_API_KEY?.trim();
const apiKey = process.env.OPENWORK_QUESTION_REPLAY_API_KEY?.trim() || gatewayKey || openaiKey;
const baseUrl = process.env.OPENWORK_QUESTION_REPLAY_BASE_URL?.trim() || (gatewayKey ? GATEWAY_URL : process.env.OPENAI_BASE_URL?.trim() || "https://api.openai.com/v1");
const model = process.env.OPENWORK_QUESTION_REPLAY_MODEL?.trim() || (baseUrl === GATEWAY_URL ? "anthropic/claude-fable-5.2" : "gpt-5.4");
const extraBodyJson = process.env.OPENWORK_QUESTION_REPLAY_EXTRA_BODY?.trim();
const extraBody = extraBodyJson ? z.record(z.string(), z.unknown()).parse(JSON.parse(extraBodyJson)) : baseUrl === GATEWAY_URL && model.startsWith("anthropic/") ? ANTHROPIC_THINKING : {};
const momentsPath = flag("--moments");
const refs = (flag("--refs") ?? "origin/dev,worktree").split(",").map((ref) => ref.trim()).filter(Boolean);
const runs = Math.max(1, Math.min(5, Number(flag("--runs") ?? 2) || 2));
const concurrency = Math.max(1, Math.min(16, Number(flag("--concurrency") ?? 4) || 4));
const only = flag("--only")?.split(",");
const out = resolve(flag("--out") ?? join(resultsDir, `${new Date().toISOString().replaceAll(":", "-")}.json`));
const resume = process.argv.includes("--resume");

if (!apiKey) {
  console.log(JSON.stringify({ status: "configuration_error", reason: "set AI_GATEWAY_API_KEY, OPENAI_API_KEY or OPENWORK_QUESTION_REPLAY_API_KEY" }));
  process.exitCode = 2;
} else if (!momentsPath) {
  console.log(JSON.stringify({ status: "configuration_error", reason: "pass --moments <moments.json>" }));
  process.exitCode = 2;
} else if (process.argv.includes("--detach")) {
  mkdirSync(dirname(out), { recursive: true });
  const log = `${out}.log`;
  const output = openSync(log, "a");
  const args = process.argv.slice(1).filter((arg, index, all) => arg !== "--detach" && arg !== "--out" && all[index - 1] !== "--out");
  const child = spawn(process.execPath, [...args, "--out", out], { detached: true, stdio: ["ignore", output, output] });
  child.unref();
  console.log(JSON.stringify({ status: "started", pid: child.pid, out, log }));
} else {
  const moments = askMomentsSchema.parse(JSON.parse(readFileSync(resolve(momentsPath), "utf8"))).filter((moment) => !only || only.includes(moment.id));
  const wordings = await Promise.all(refs.map(loadWording));
  const commits = Object.fromEntries(refs.map((ref) => [ref, ref === "worktree" ? "working tree" : execFileSync("git", ["rev-parse", ref], { cwd: repoDir, encoding: "utf8" }).trim()]));
  const replayModel = askReplayModel({ baseUrl, apiKey, model, extraBody });
  const key = (row: { moment: string; ref: string; run: number }) => `${row.moment}|${row.ref}|${row.run}`;
  const earlier = resume && existsSync(out) ? z.object({ results: z.array(askRowSchema) }).parse(JSON.parse(readFileSync(out, "utf8"))).results : [];
  const results: AskRow[] = earlier.filter((row) => moments.some((moment) => moment.id === row.moment) && refs.includes(row.ref) && row.run <= runs);
  const failures: AskFailure[] = [];
  const done = new Set(results.map(key));
  const startedAt = new Date().toISOString();
  const report = (status: "running" | "finished") => ({
    status,
    model,
    baseUrl,
    extraBody,
    extraBodyRefused: results.filter((row) => row.extraBodyRefused).length,
    refs,
    runs,
    moments: moments.length,
    startedAt,
    updatedAt: new Date().toISOString(),
    wording: Object.fromEntries(wordings.map(({ ref, systemPrompt, questionDescription, askDescription }) => [ref, { commit: commits[ref], systemPrompt, questionDescription, askDescription }])),
    summary: summarizeAskReplay(results),
    failures,
    results,
  });
  const save = (status: "running" | "finished") => {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(`${out}.tmp`, JSON.stringify(report(status), null, 2));
    renameSync(`${out}.tmp`, out);
  };

  const jobs = Array.from({ length: runs }, (_, index) => index + 1)
    .flatMap((run) => moments.flatMap((moment) => wordings.map((wording) => ({ moment, wording, run, tries: 0 }))))
    .filter((job) => !done.has(key({ moment: job.moment.id, ref: job.wording.ref, run: job.run })));
  console.log(`${model} at ${baseUrl}: ${jobs.length} calls (${moments.length} moments x ${refs.length} refs x ${runs} runs, ${done.size} already done) -> ${out}`);
  const work = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      try {
        const row = await runAskReplay({ ...job, model: replayModel });
        results.push(row);
        console.log(askRowLine(row));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A failed call goes to the back of the queue once before it counts as a failure.
        if (job.tries < 1) jobs.push({ ...job, tries: job.tries + 1 });
        else failures.push({ moment: job.moment.id, group: job.moment.group, ref: job.wording.ref, run: job.run, error: message });
        console.log(`${job.tries < 1 ? "RETRY" : "ERROR"} ${job.moment.id} ${job.wording.ref} #${job.run} ${message}`);
      }
      save("running");
    }
  };
  await Promise.all(Array.from({ length: concurrency }, work));
  save("finished");
  const { results: _results, wording: _wording, ...summary } = report("finished");
  console.log(JSON.stringify(summary, null, 2));
  process.exitCode = failures.length ? 1 : 0;
}
