import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { denFetch, type DenSession } from "@openwork/behaviors";
import { SkipError, type Seed } from "@openwork/env";
import { z } from "zod";

const cli = fileURLToPath(new URL("../../packages/cli/bin/openwork.mjs", import.meta.url));
const requireDesktop = createRequire(new URL("../../apps/desktop/package.json", import.meta.url));
const route = "/v1/computer-terminals";
const rulesRoute = "/v1/org/computer-rules";
const accessCode = /^Access code: ([0-9a-f]{32})$/m;
const computerSchema = z.object({ id: z.string(), label: z.string(), platform: z.string() });
const listSchema = z.object({ computers: z.array(computerSchema) });
const errorSchema = z.object({ error: z.string().min(1), message: z.string().min(1) }).strict();
const rulesSchema = z.object({
  rules: z.object({ nativeTerminals: z.boolean(), runCode: z.boolean(), requireSandboxOnPersonal: z.boolean() }),
});

export const terminalTarget = "Build box";
export const supportedTargets = ["local/host"];

type Pty = {
  onData(receive: (data: string) => void): { dispose(): void };
  onExit(receive: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
  write(data: string): void;
  kill(signal: string): void;
};
type SpawnPty = (file: string, args: string[], options: {
  name: string; cols: number; rows: number; cwd: string; env: Record<string, string>;
}) => Pty;

function startCli(spawn: SpawnPty, resources: AsyncDisposableStack, home: string, args: string[]) {
  const pty = spawn(process.execPath, [cli, "computers", ...args], {
    name: "xterm-256color", cols: 120, rows: 30, cwd: home,
    env: {
      HOME: home, PATH: "/usr/bin:/bin", TERM: "xterm-256color", OPENWORK_CONFIG_DIR: join(home, ".openwork"),
    },
  });
  // Keep the terminal display in memory only: the host prints a private code.
  // Assertions receive matches from synthetic shell output, never the transcript.
  let display = "";
  let exitCode: number | undefined;
  const data = pty.onData(chunk => { display = (display + chunk).slice(-65_536); });
  const exited = pty.onExit(event => { exitCode = event.signal ? 128 + event.signal : event.exitCode; });
  resources.defer(async () => {
    try {
      if (exitCode === undefined) {
        pty.kill("SIGTERM");
        const deadline = Date.now() + 3_000;
        while (exitCode === undefined && Date.now() < deadline) await wait(25);
        if (exitCode === undefined) pty.kill("SIGKILL");
      }
    } finally {
      data.dispose();
      exited.dispose();
      display = "";
    }
  });
  return {
    match(pattern: RegExp) {
      const matched = display.replaceAll("\r", "").match(pattern);
      return matched?.[1] ?? matched?.[0];
    },
    includes: (text: string) => display.includes(text),
    type: (text: string) => pty.write(text),
    exitCode: () => exitCode,
  };
}

type CliTerminal = ReturnType<typeof startCli>;

export async function computerTerminalsWorld(seed: Seed) {
  return terminalWorkshop(seed, false);
}

export async function terminalWorkshop(seed: Seed, web: boolean) {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new SkipError("a macOS or Linux host for the shell continuity witness");
  }
  for (const name of ["OPENWORK_EVAL_MYSQL_URL", "DATABASE_REDIS_URL"]) {
    const url = process.env[name]?.trim();
    if (url && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) {
      throw new Error(`The computer terminals proof requires a loopback ${name}.`);
    }
  }
  const { spawn } = requireDesktop("node-pty") as { spawn: SpawnPty };
  const den = await seed.den({
    web,
    env: { DEN_DEPLOYMENT: "self_hosted", DEN_FEATURE_COMPUTERS: "true", DEN_FEATURE_COMPUTER_TERMINALS: undefined },
    org: { name: "Terminal Workshop", members: { teammate: { name: "Workshop teammate" } } },
  });
  if (!den.database || den.placement?.kind !== "local") {
    throw new Error("The computer terminals proof needs a disposable self-hosted Den.");
  }
  const admin = den.admin;
  const teammate = den.members.teammate!;
  const orgResult = await seed.api(admin, "/v1/org");
  const { organization } = z.object({ organization: z.object({ id: z.string(), slug: z.string() }) }).parse(orgResult.body);
  const me = await seed.api(admin, "/v1/me");
  const { user } = z.object({ user: z.object({ id: z.string(), email: z.string() }) }).parse(me.body);
  const request = (session: DenSession, path: string, method = "GET", body?: unknown) => denFetch(session, path, {
    method, redirect: "error", signal: AbortSignal.timeout(5_000),
    headers: { authorization: `Bearer ${session.token}`, "x-openwork-org-id": organization.id },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const resources = new AsyncDisposableStack();
  try {
    const profile = JSON.stringify({
      active: "self-hosted",
      profiles: {
        "self-hosted": {
          baseUrl: den.ref.apiUrl, accessToken: admin.token, expiresAt: null, user,
          orgId: organization.id, orgSlug: organization.slug, createdAt: new Date().toISOString(),
        },
      },
    });
    async function signedInHome(label: string) {
      const home = await mkdtemp(`${seed.tmpPath(label)}-`);
      resources.defer(() => rm(home, { recursive: true, force: true }));
      await mkdir(join(home, ".openwork"), { mode: 0o700 });
      await writeFile(join(home, ".openwork", "profiles.json"), profile, { mode: 0o600 });
      return home;
    }
    const hostHome = await signedInHome("terminal-host");
    const viewerHome = await signedInHome("terminal-viewer");
    function issuedCode(host: CliTerminal) {
      const code = host.match(accessCode);
      if (!code) throw new Error("The host hasn't shown an access code.");
      return code;
    }
    return {
      den, hostHome, platform: process.platform,
      async nameDesktop(id: string, label: string) {
        const result = await request(admin, `/v1/remote-devices/${id}`, "PATCH", { label });
        if (!result.response.ok) throw new Error(`Could not name the source desktop: HTTP ${result.response.status}`);
      },
      async terminalList(who: "owner" | "teammate" = "owner") {
        const { response, body } = await request(who === "owner" ? admin : teammate, route);
        const failure = errorSchema.safeParse(body);
        return {
          status: response.status,
          computers: response.ok ? listSchema.parse(body).computers : [],
          error: failure.data?.error,
        };
      },
      async computersStatus() {
        return (await request(admin, "/v1/computers")).response.status;
      },
      async registeredDevices() {
        const { body } = await request(admin, "/v1/remote-devices");
        return z.object({ devices: z.array(computerSchema) }).parse(body).devices;
      },
      async enableFeature() {
        const { response } = await request(admin, `/v1/admin/organizations/${organization.id}/capabilities`, "PUT", {
          capabilities: { computerTerminals: true },
        });
        return response.status;
      },
      async enablePolicy() {
        const { response, body } = await request(admin, rulesRoute, "PATCH", { nativeTerminals: true, runCode: true });
        const rules = rulesSchema.safeParse(body);
        return { status: response.status, rules: rules.data?.rules };
      },
      share: () => startCli(spawn, resources, hostHome, ["join", "--name", terminalTarget]),
      shareForChat: (source: string) => startCli(spawn, resources, hostHome, ["join", "--name", terminalTarget, "--from", source]),
      viewer: (computerId: string) => startCli(spawn, resources, viewerHome, ["terminal", computerId]),
      codeShown: (host: CliTerminal) => host.match(accessCode) !== undefined,
      enterCode: (viewer: CliTerminal, host: CliTerminal) => viewer.type(`${issuedCode(host)}\r`),
      codeEchoed: (viewer: CliTerminal, host: CliTerminal) => viewer.includes(issuedCode(host)),
      async tryAttach(host: CliTerminal, computerId: string, who: "owner" | "teammate", wrongCode = false) {
        const code = issuedCode(host);
        const suppliedCode = wrongCode ? `${code[0] === "0" ? "1" : "0"}${code.slice(1)}` : code;
        const { response, body } = await request(who === "owner" ? admin : teammate, `${route}/client`, "POST", {
          computerId, code: suppliedCode, after: 0, action: "open",
        });
        return { status: response.status, safeError: errorSchema.safeParse(body).success };
      },
      async [Symbol.asyncDispose]() { await resources.disposeAsync(); },
    };
  } catch (error) {
    await resources.disposeAsync();
    throw error;
  }
}
