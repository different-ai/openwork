import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { engineSessionProbe } from "@openwork/behaviors";
import { eventually, type Place, type Seed } from "@openwork/env";
import { configureProvider } from "./chat.ts";
import { terminalWorkshop } from "./computer-terminals.ts";

export const laptop = "Travel MacBook";

export async function nativeComputerChat(seed: Seed, { place }: { place: Place }) {
  const resources = new AsyncDisposableStack();
  try {
    const terminals = resources.use(await terminalWorkshop(seed, true));
    if (await terminals.enableFeature() !== 200 || (await terminals.enablePolicy()).status !== 200) {
      throw new Error("The disposable organization could not turn on native terminals.");
    }
    const mock = (await seed.mock({ isolatedProcessEnv: true }).boot(place)).handle;
    resources.defer(() => mock.stop());
    const root = await mkdtemp("/private/tmp/ow-nc-");
    resources.defer(() => rm(root, { recursive: true, force: true }));
    const workspacePath = join(root, "travel");
    await mkdir(workspacePath, { recursive: true });
    const provider = {
      model: "computer-proof/witness", permission: { shell: "allow" },
      provider: { "computer-proof": {
        npm: "@ai-sdk/openai-compatible", name: "Computer proof witness",
        options: { baseURL: `${mock.url}/v1`, apiKey: "sk-isolated-proof-only" },
        models: { witness: { name: "Computer proof witness", tool_call: true } },
      } },
    };
    await writeFile(join(workspacePath, "opencode.json"), JSON.stringify(provider));
    const app = await seed.desktop({
      den: terminals.den, as: "admin", workspace: false, profileDir: join(root, "profile"),
      env: { OPENWORK_AUTOMATION_RUNNER: "on", OPENWORK_ENGINE_V2_PREVIEW: "1" },
    });
    resources.defer(() => app.stop());
    const source = await eventually(async () => (await terminals.registeredDevices())[0], {
      within: 60_000, label: "the laptop registers with Den",
    });
    if (!source) throw new Error("The source laptop did not register.");
    await terminals.nameDesktop(source.id, laptop);
    await eventually(() => seed.evalIn(app, () => {
      const route = window.__openwork?.slice?.("route");
      return Boolean(route && "connected" in route && route.connected && "loading" in route && !route.loading);
    }), { within: 60_000, label: "the desktop connects to the workspace server" });
    const { workspaceId } = await seed.workspace(app, workspacePath);
    await configureProvider(seed, app, workspaceId, "computer-proof", "witness", provider, "v2");
    const { sessionId } = await seed.session(app, { title: "Release checks" });
    const chat = engineSessionProbe({ engine: "v2", surface: app, workspaceId });
    const nonce = randomUUID();
    await writeFile(join(terminals.hostHome, "build.txt"), nonce);
    const output = (dir: string) => readFile(join(dir, "receipt.txt"), "utf8").catch((error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
      throw error;
    });
    return {
      app, sessionId, nonce, platform: terminals.platform, hostDirectory: basename(terminals.hostHome),
      share: () => terminals.shareForChat(laptop),
      shared: terminals.codeShown,
      files: () => Promise.all([output(terminals.hostHome), output(workspacePath)]),
      async script(promptMarker: string, command: string, computer?: string, next?: string) {
        const response = await fetch(`${mock.url}/admin/agent-workloads`, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ workloads: [{ promptMarker, latestUserTurn: true,
            finalReply: "No result.", finalReplyFrom: "last-tool-text",
            steps: [command, ...(next ? [next] : [])].map(command => computer
              ? { tool: "runs_on", arguments: { jobs: [{ computer, command }] } } : { tool: "shell", arguments: { command } }),
          }] }),
        });
        if (!response.ok) throw new Error(`Could not prepare the shell turn: HTTP ${response.status}`);
      },
      async result(command: string, computer?: string) {
        const { data } = await chat.snapshot(sessionId);
        return data?.messages.flatMap(message => message.parts).findLast(part =>
          (computer ? part.tool === "runs_on" && Array.isArray(part.input.jobs) && part.input.jobs.some((job: unknown) =>
            job && typeof job === "object" && "computer" in job && job.computer === computer && "command" in job && job.command === command)
            : part.tool === "shell" && part.input.command === command) && ["completed", "error"].includes(part.status));
      },
      async [Symbol.asyncDispose]() { await resources.disposeAsync(); },
    };
  } catch (error) { await resources.disposeAsync(); throw error; }
}
