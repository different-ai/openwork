import { randomUUID } from "node:crypto";
import type { NativeRunResult } from "./native-chat.js";

type Scope = { directory: string; rootId: string; deviceId: string; grantId: string };
type Job = Scope & { controller: AbortController; state: string; result?: NativeRunResult };

export function nativeJobs() {
  const jobs = new Map<string, Job>();
  return {
    start(scope: Scope, run: (signal: AbortSignal) => Promise<NativeRunResult>) {
      if (jobs.size >= 128) throw new Error("Too many pending computer results. Check earlier runs first. Nothing ran.");
      const id = randomUUID();
      const job: Job = { ...scope, controller: new AbortController(), state: "Running" };
      jobs.set(id, job);
      void run(job.controller.signal).then(result => {
        job.state = `Exit code: ${result.exitCode}.${result.truncated ? " Output truncated." : ""}`;
        job.result = result;
      }, error => {
        job.state = error instanceof Error ? error.message : "Could not verify the outcome. Check the computer before retrying.";
      }).finally(() => {
        setTimeout(() => jobs.delete(id), 15 * 60_000).unref();
      });
      return id;
    },
    async follow(directory: string, rootId: string, id: string, cancel: boolean,
      authorized: (deviceId: string, grantId: string) => Promise<boolean>) {
      const job = jobs.get(id);
      if (!job || job.directory !== directory || job.rootId !== rootId || !await authorized(job.deviceId, job.grantId)) {
        throw new Error("That run is no longer available in this chat. Check the computer before retrying.");
      }
      if (cancel && job.state === "Running") {
        job.controller.abort();
        job.state = "Stop requested. The command may have partly run.";
      }
      return `[native:${job.deviceId}] ${job.state}${job.result ? `\n${job.result.output}` : ""}`;
    },
    close() {
      for (const job of jobs.values()) job.controller.abort();
      jobs.clear();
    },
  };
}
