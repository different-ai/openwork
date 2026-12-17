import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { join } from "node:path";
import type { Seed } from "@openwork/env";
import { isRecord, readBody, sendJson, sendMockError } from "./openwork-server-cli.ts";
import { packagedLaunchWorld } from "./packaged-first-launch.ts";

async function issueLoopbackCertificate(dir: string) {
  const ca = join(dir, "fixture-ca.pem");
  const leaf = join(dir, "fixture-leaf.pem");
  await writeFile(join(dir, "leaf.ext"), "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:den.openwork.test\n");
  function openssl(...args: string[]) {
    execFileSync("openssl", args, { cwd: dir, stdio: "pipe", timeout: 10_000 });
  }
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=OpenWork smoke root", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-keyout", "root.key", "-out", ca);
  openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-keyout", "leaf.key", "-out", "leaf.csr");
  openssl("x509", "-req", "-in", "leaf.csr", "-CA", ca, "-CAkey", "root.key", "-CAcreateserial", "-out", leaf, "-days", "1", "-extfile", "leaf.ext");
  return { ca, key: await readFile(join(dir, "leaf.key")), cert: await readFile(leaf) };
}

async function startActivationDen(cert: Awaited<ReturnType<typeof issueLoopbackCertificate>>) {
  const proxy = process.env.OPENWORK_EVAL_DEN_PROXY === "1";
  const grant = randomUUID();
  const token = randomUUID();
  const user = { id: "fixture-member", email: "member@example.com", name: null };
  const org = { id: "fixture-org", slug: "fixture", name: "Fixture workspace", role: "member" };
  let exchangeCount = 0;
  let selectedOrg: string | null = null;
  const orgList = Promise.withResolvers<void>();
  const server = createServer({ key: cert.key, cert: cert.cert }, (request, response) => {
    const serve = async () => {
      const route = (request.url ?? "").split("?", 1)[0];
      if (route === "/api/runtime-config") return sendJson(response, 200, { denApiUrl: proxy ? "/api/den" : origin });
      if (proxy && !route.startsWith("/api/den/")) return sendJson(response, 404, { error: "expected_proxy" });
      const path = proxy ? route.slice("/api/den".length) : route;
      if (path === "/v1/app-version") return sendJson(response, 200, { minAppVersion: "0.0.0", latestAppVersion: "0.0.0" });
      if (path === "/v1/auth/desktop-handoff/exchange" && request.method === "POST") {
        const body: unknown = JSON.parse(await readBody(request));
        if (!isRecord(body) || body.grant !== grant || exchangeCount !== 0) return sendJson(response, 403, { error: "invalid_grant" });
        exchangeCount++;
        return sendJson(response, 200, { user, token, organization: org, connectEnabled: false });
      }
      if (request.headers.authorization !== `Bearer ${token}`) return sendJson(response, 401, { error: "unauthenticated" });
      switch (path) {
        case "/v1/me": return sendJson(response, 200, { user });
        case "/v1/me/orgs":
          await orgList.promise;
          return sendJson(response, 200, { orgs: [org], activeOrgId: selectedOrg });
        case "/v1/me/active-organization": {
          const body: unknown = JSON.parse(await readBody(request));
          if (request.method !== "POST" || !isRecord(body) || body.organizationId !== org.id) return sendJson(response, 400, { error: "invalid_organization" });
          selectedOrg = org.id;
          return sendJson(response, 200, { activeOrgId: selectedOrg });
        }
        case "/v1/me/desktop-config": return sendJson(response, 200, { desktopUpdatePolicy: { mode: "managed", organizationId: org.id, memberId: user.id }, connectEnabled: false });
        case "/v1/llm-providers": return sendJson(response, 200, { llmProviders: [] });
        case "/v1/inference-providers": return sendJson(response, 200, { inferenceProviders: [] });
        case "/v1/org": return sendJson(response, 200, {
          organization: org, currentMember: { id: user.id, role: org.role, permissions: [] },
          capabilities: {}, features: {}, members: [], teams: [],
        });
        case "/v1/me/library": return sendJson(response, 200, { items: [], nextCursor: null });
        case "/v1/mcp-connections": return sendJson(response, 200, { connections: [] });
        case "/v1/notifications": return sendJson(response, 200, { notifications: [], nextCursor: null });
        case "/v1/personal-agents": return sendJson(response, 200, { items: [], nextCursor: null });
        case "/v1/resources": return sendJson(response, 200, { organizationId: org.id, orgMemberId: user.id, teamIds: [], resources: {} });
        case "/v1/marketplaces": return sendJson(response, 200, { items: [] });
        default: return sendJson(response, 404, { error: "no_fixture_route" });
      }
    };
    void serve().catch(error => sendMockError(response, error));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("HTTPS fixture failed to bind a TCP port");
  const origin = `https://den.openwork.test:${address.port}`;
  return {
    origin,
    apiBaseUrl: proxy ? `${origin}/api/den` : origin,
    code: `openwork://den-auth?${new URLSearchParams({ grant, denBaseUrl: origin })}`,
    exchanges: () => exchangeCount,
    selectedOrg: () => selectedOrg,
    offerSingleOrg: () => orgList.resolve(),
    async close() {
      orgList.resolve();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}

export async function enterpriseFirstLaunchActivationWorld(seed: Seed) {
  const dir = await mkdtemp(`${seed.tmpPath("enterprise-activation-den")}-`);
  const bootstrapPath = join(dir, "desktop-bootstrap.json");
  let closeDen: (() => Promise<void>) | undefined;
  const disposeDen = async () => {
    try { await closeDen?.(); } finally { await rm(dir, { recursive: true, force: true }); }
  };
  try {
    const cert = await issueLoopbackCertificate(dir);
    // Electron's net.fetch uses Chromium's NSS trust store, not Node's extra CAs.
    const db = join(dir, ".pki", "nssdb");
    await mkdir(db, { recursive: true });
    execFileSync("certutil", ["-N", "-d", `sql:${db}`, "--empty-password"]);
    execFileSync("certutil", ["-A", "-d", `sql:${db}`, "-n", "Smoke Den", "-t", "C,,", "-i", cert.ca]);
    const den = await startActivationDen(cert);
    closeDen = den.close;
    const launch = await packagedLaunchWorld("enterprise-first-launch-activation", undefined, {
      HOME: dir,
      NODE_EXTRA_CA_CERTS: cert.ca,
      OPENWORK_DESKTOP_BOOTSTRAP_PATH: bootstrapPath,
      OPENWORK_ENTERPRISE_ACTIVATION_AUTO_CONFIRM: "1",
    });
    return {
      ...launch,
      den,
      async diskActivation(): Promise<unknown> {
        const raw = await readFile(bootstrapPath, "utf8").catch((error: unknown) => {
          if (isRecord(error) && error.code === "ENOENT") return null;
          throw error;
        });
        if (raw === null) return null;
        const config: unknown = JSON.parse(raw);
        return isRecord(config) ? config.enterpriseActivation ?? null : null;
      },
      async [Symbol.asyncDispose]() {
        try { await launch[Symbol.asyncDispose](); } finally { await disposeDen(); }
      },
    };
  } catch (error) {
    await disposeDen();
    throw error;
  }
}
