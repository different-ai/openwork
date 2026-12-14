import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

const discoverySchema = z.object({ baseUrl: z.string().url(), token: z.string().min(1) });
const receiptSchema = z.object({ ok: z.boolean(), code: z.string().optional(), result: z.unknown().optional() });
const verificationUrlSchema = z.string().refine((value) => {
  if (!/^https?:\/\//i.test(value) || /[\u0000-\u0020\u007f-\u009f]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password;
});
const startedSchema = z.object({
  userCode: z.string().min(1), verificationUri: verificationUrlSchema,
  verificationUriComplete: verificationUrlSchema.optional(), expiresAt: z.number().finite(),
});
const statusSchema = z.object({
  state: z.enum(["pending", "approved", "denied", "expired", "unsupported", "failed", "signed_in"]),
  email: z.string().optional(), org: z.object({ id: z.string(), name: z.string() }).optional(),
});

const actionsSchema = z.object({ ok: z.literal(true), actions: z.array(z.object({ id: z.string() })) });
const requestFailureSchema = z.discriminatedUnion("reason", [
  z.object({ state: z.literal("failed"), reason: z.literal("den_unreachable"), host: z.string() }),
  z.object({ state: z.literal("failed"), reason: z.literal("den_refused"), host: z.string(), httpStatus: z.number().int().min(400).max(499) }),
]);
const signedInConflictSchema = z.object({ state: z.literal("failed"), reason: z.literal("already_signed_in") });

function requestFailureMessage(value: unknown): string | undefined {
  const failure = requestFailureSchema.safeParse(value);
  if (!failure.success) return undefined;
  const host = failure.data.host;
  if (host.length > 300 || !/^(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::[0-9]{1,5})?$/i.test(host)
    || !URL.canParse(`http://${host}`)) return undefined;
  const url = new URL(`http://${host}`);
  if (!url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) return undefined;
  return failure.data.reason === "den_refused"
    ? `${host} refused the request (HTTP ${failure.data.httpStatus}). Check the server address or try again later.`
    : `Couldn't reach ${host}. Check the network and try again.`;
}

const activationRecoverySchema = z.object({
  state: z.literal("failed"), reason: z.literal("activation_recovery"), message: z.string().max(512),
});

function activationRecoveryMessage(value: unknown): string | undefined {
  const recovery = activationRecoverySchema.safeParse(value);
  if (!recovery.success) return undefined;
  const { message } = recovery.data;
  if (["Linking was cancelled.", "Sign-in took too long. Start sign-in again.",
    "OpenWork couldn't confirm this sign-in. Start sign-in again.", "Open OpenWork and try again.",
    "Enter a valid OpenWork server address.", "This OpenWork app doesn't use Enterprise activation. Sign in normally.",
    "OpenWork Enterprise needs to trust this server before remote sign-in. Open OpenWork on that computer, confirm the server addresses, then run `openwork login` again."].includes(message)) return message;
  // The only interpolated recovery copy carries a canonical origin, never a
  // path, credentials, response body, or arbitrary exception text.
  const origin = /^(https?:\/\/[^\s]+) sent server settings OpenWork can't use\. Contact your IT team\.$/.exec(message)?.[1]
    ?? /^Couldn't verify server settings for (https?:\/\/[^\s]+)\. Check your network or VPN and try again\.$/.exec(message)?.[1];
  if (origin && URL.canParse(origin) && new URL(origin).origin === origin) return message;
}

class DesktopSetupError extends Error {
  constructor(readonly reason: "unavailable" | "unsafe" | "not_ready" | "permission") { super(reason); }
}

async function readyDesktopBridge(signal: AbortSignal) {
  const deadline = Date.now() + 20_000;
  let available = false;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      const bridge = await desktopBridge();
      const response = await fetch(new URL("/actions", bridge.baseUrl), {
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.min(1_000, deadline - Date.now())))]),
        headers: { authorization: `Bearer ${bridge.token}` },
      });
      available = true;
      if (response.status === 401 || response.status === 403) throw new DesktopSetupError("permission");
      if (response.ok) {
        const actions = actionsSchema.safeParse(await response.json());
        if (actions.success && ["auth.device-login.start", "auth.device-login.status"].every((id) => actions.data.actions.some((action) => action.id === id))) {
          signal.throwIfAborted();
          return bridge;
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof DesktopSetupError && error.reason !== "unavailable") throw error;
    }
    await delay(Math.min(250, Math.max(1, deadline - Date.now())), undefined, { signal });
  }
  throw new DesktopSetupError(available ? "not_ready" : "unavailable");
}

function startDesktopMessage(): string {
  return process.platform === "darwin"
    ? "Cannot reach the local OpenWork app. Start OpenWork (open -a OpenWork), then run this command again."
    : "Cannot reach the local OpenWork app. Start OpenWork, then run this command again.";
}

async function desktopBridge() {
  if (!process.getuid) throw new DesktopSetupError("unsafe");
  const uid = process.getuid();
  const appData = process.platform === "darwin"
    ? join(homedir(), "Library", "Application Support")
    : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const explicit = process.env.OPENWORK_UI_CONTROL_DISCOVERY?.trim();
  const candidates = explicit ? [explicit] : [join(appData, "com.differentai.openwork", "openwork-ui-control.json")];
  for (const candidate of candidates) {
    try {
      const file = resolve(candidate);
      let current = dirname(file);
      let privateAncestor = false;
      while (true) {
        const info = await lstat(current);
        if (!info.isDirectory() || (info.uid !== uid && info.uid !== 0)
          || ((info.mode & 0o022) !== 0 && !(info.uid === 0 && (info.mode & 0o1000) !== 0))) {
          throw new Error("Untrusted desktop profile");
        }
        if (info.uid === uid && (info.mode & 0o077) === 0) privateAncestor = true;
        const parent = dirname(current);
        if (parent === current) break;
        current = parent;
      }
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.uid !== uid || (info.mode & 0o022) !== 0
          || (!privateAncestor && (info.mode & 0o077) !== 0)) throw new Error("Untrusted desktop discovery");
        const bridge = discoverySchema.parse(JSON.parse(await handle.readFile("utf8")));
        const url = new URL(bridge.baseUrl);
        if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port
          || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
          throw new Error("Non-local desktop bridge");
        }
        return bridge;
      } finally { await handle.close(); }
    } catch (error) {
      const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
      throw new DesktopSetupError(missing ? "unavailable" : "unsafe");
    }
  }
  throw new DesktopSetupError("unavailable");
}

function printable(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

export async function runDesktopDeviceLogin(argv: string[]): Promise<number> {
  const requestId = randomUUID();
  const args: { requestId: string; baseUrl?: string; apiBaseUrl?: string; force?: boolean } = { requestId };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      console.log("openwork-server login [--base-url URL] [--api-base-url URL] [--force]");
      return 0;
    }
    if (arg === "--force") { args.force = true; continue; }
    if ((arg === "--base-url" || arg === "--api-base-url") && argv[i + 1]) {
      const value = argv[++i];
      if (arg === "--base-url") args.baseUrl = value;
      else args.apiBaseUrl = value;
      continue;
    }
    console.error("Unknown or missing login option. Use --help.");
    return 1;
  }
  if (process.platform === "win32") {
    console.error("The device sign-in command is not available on Windows. Use the sign-in link instead.");
    return 4;
  }
  let cancel: (() => Promise<unknown>) | undefined;
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const bridge = await readyDesktopBridge(stop.signal);
    async function request(kind: "query" | "command", id: string, input: unknown = {}, cleanup = false) {
      if (!cleanup) stop.signal.throwIfAborted();
      // Leave bridge overhead above the renderer's two startup budgets.
      const timeout = AbortSignal.timeout(id === "auth.device-login.start" ? 25_000 : 15_000);
      const signal = cleanup ? timeout : AbortSignal.any([stop.signal, timeout]);
      const response = await fetch(new URL(`/${kind}`, bridge.baseUrl), {
        method: "POST", redirect: "error", signal,
        headers: { authorization: `Bearer ${bridge.token}`, "content-type": "application/json" },
        body: JSON.stringify({ id, args: input }),
      }).catch(() => { throw new DesktopSetupError("unavailable"); });
      if (!response.ok) throw new Error("Desktop control request failed");
      const receipt = receiptSchema.parse(await response.json());
      if (!cleanup) stop.signal.throwIfAborted();
      return receipt;
    }
    stop.signal.throwIfAborted();
    cancel = async () => {
      const deadline = Date.now() + 20_000;
      let receipt = await request("command", "auth.device-login.cancel", { requestId }, true);
      while (!receipt.ok && receipt.code === "conflict" && Date.now() < deadline) {
        await delay(250);
        receipt = await request("command", "auth.device-login.cancel", { requestId }, true);
      }
    };
    const start = await request("command", "auth.device-login.start", args);
    if (!start.ok) {
      cancel = undefined;
      console.error(start.code === "unsupported" || start.code === "not_found"
        ? "OpenWork is not ready for device sign-in. Start or update OpenWork, then run this command again."
        : "Device sign-in could not start. Check the OpenWork app and try again.");
      return 1;
    }
    if (statusSchema.safeParse(start.result).data?.state === "unsupported") {
      console.error("Device sign-in is not available on this server. Use the sign-in link instead.");
      return 4;
    }
    if (signedInConflictSchema.safeParse(start.result).success) {
      cancel = undefined;
      console.error("OpenWork is already signed in. Use --force to replace that sign-in.");
      return 1;
    }
    const startRequestFailure = activationRecoveryMessage(start.result) ?? requestFailureMessage(start.result);
    if (startRequestFailure) {
      console.error(startRequestFailure);
      return 1;
    }
    const started = startedSchema.parse(start.result);
    const code = printable(started.userCode).replace(/[\s-]/g, "").toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) throw new Error("Invalid public user code");
    console.log("To sign in, open this link in a browser on any device:");
    console.log(started.verificationUriComplete ?? started.verificationUri);
    console.log(`Then check the code ${code.slice(0, 4)}-${code.slice(4)} and choose the organization.`);
    console.log("Waiting for approval…");
    const deadline = Math.min(started.expiresAt, Date.now() + 15 * 60_000);
    while (!stop.signal.aborted && Date.now() < deadline) {
      await delay(1_000, undefined, { signal: stop.signal });
      const receipt = await request("query", "auth.device-login.status", { requestId });
      if (!receipt.ok) throw new Error("Desktop status unavailable");
      const status = statusSchema.parse(receipt.result);
      if (status.state === "pending" || status.state === "approved") continue;
      if (status.state === "signed_in" && status.email && status.org) {
        cancel = undefined;
        console.log(`Signed in as ${printable(status.email)} in ${printable(status.org.name)}.`);
        return 0;
      }
      console.error(activationRecoveryMessage(receipt.result) ?? requestFailureMessage(receipt.result) ?? (status.state === "unsupported"
        ? "Device sign-in is not available on this server. Use the sign-in link instead."
        : `Device sign-in ${status.state}.`));
      return status.state === "denied" ? 2 : status.state === "expired" ? 3 : status.state === "unsupported" ? 4 : 1;
    }
    console.error(stop.signal.aborted ? "Device sign-in cancelled." : "Device sign-in expired.");
    return stop.signal.aborted ? 130 : 3;
  } catch (error) {
    console.error(stop.signal.aborted ? "Device sign-in cancelled."
      : error instanceof DesktopSetupError ? error.reason === "unavailable" ? startDesktopMessage()
        : error.reason === "not_ready" ? "OpenWork is not ready for device sign-in. Start or update OpenWork, then run this command again."
        : error.reason === "permission" ? "OpenWork refused local bridge authorization. Restart OpenWork with your owner-only profile, then run this command again."
        : "Device sign-in cannot safely use this desktop profile. Use an owner-only OpenWork profile and run this command again."
        : "Device sign-in failed. Try again or use the sign-in link instead.");
    return stop.signal.aborted ? 130 : 1;
  } finally {
    await cancel?.().catch(() => undefined);
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}
