import { randomBytes } from "node:crypto"
import { channel } from "node:diagnostics_channel"
import { access, mkdir, mkdtemp, realpath, stat } from "node:fs/promises"
import { openLocalState } from "./local-state.mjs"
import { createServer } from "node:net"
import { homedir, tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

const repo = fileURLToPath(new URL("../../../../", import.meta.url))
const denDirectory = fileURLToPath(new URL("../../den-api/", import.meta.url))
const testModelId = "local-test"
const loopback = "127.0.0.1"
const keepEnvironment = ["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", "LANG", "LC_ALL", "NODE_PATH", "WORKERD_BIN"]
let usedDenHarness = false

function token() {
  return randomBytes(32).toString("base64url")
}

function mysqlUrl(value) {
  try {
    const url = new URL(value)
    if (url.protocol === "mysql:" && url.hostname === loopback && !url.search && !url.hash && (!url.pathname || url.pathname === "/")) {
      return url.href
    }
  } catch {}
  throw new Error("DEN_API_TEST_MYSQL_URL must point to a disposable MySQL instance on 127.0.0.1, without a database or query string.")
}

function localModelFromEnvironment() {
  const address = process.env.OPENWORK_CHAT_MODEL_URL?.trim()
  const id = process.env.OPENWORK_CHAT_MODEL_ID?.trim()
  if (!address && !id) return null
  const url = address && URL.parse(address)
  if (!id || !url || url.protocol !== "http:" || url.hostname !== loopback || !url.port || url.username || url.password || url.search || url.hash) {
    throw new Error("Set both OPENWORK_CHAT_MODEL_URL (loopback HTTP, explicit port) and OPENWORK_CHAT_MODEL_ID to use a local model.")
  }
  return { url: url.href.replace(/\/+$/, ""), id }
}

async function rejectDotenv() {
  for (const file of new Set([join(denDirectory, ".env.local"), join(denDirectory, ".env"), join(process.cwd(), ".env")])) {
    try {
      await access(file)
    } catch (error) {
      if (error.code === "ENOENT") continue
      throw error
    }
    throw new Error("Local Cloud will not load Den dotenv files. Run from apps/server with no Den or working-directory .env files.")
  }
}

async function reservePort(exclude = []) {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, loopback, resolve)
  })
  const { port } = server.address()
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return exclude.includes(port) ? reservePort(exclude) : port
}

async function denOrigin(den) {
  const probe = token()
  const requests = channel("http.server.request.start")
  let port
  const observe = ({ request }) => {
    if (request.headers["x-local-cloud-listener-probe"] === probe && request.socket.localAddress === loopback) {
      port = request.socket.localPort
    }
  }
  requests.subscribe(observe)
  try {
    const result = await den.request(null, "GET", "/health", { headers: { "x-local-cloud-listener-probe": probe } })
    if (result.status !== 200 || result.body?.service !== "den-api" || !port) throw new Error("Den HTTP listener did not identify itself.")
    return `http://${loopback}:${port}`
  } finally {
    requests.unsubscribe(observe)
  }
}

function inside(parent, path) {
  const fromParent = relative(parent, path)
  return fromParent !== ".." && !fromParent.startsWith(`..${sep}`) && !isAbsolute(fromParent)
}

function requireOk(result, action) {
  if (result.status < 200 || result.status >= 300) {
    const code = result.body?.error
    throw new Error(`${action} failed (HTTP ${result.status}${typeof code === "string" && /^[a-z_]+$/.test(code) ? `, ${code}` : ""}).`)
  }
  return result.body
}

export async function startLocalCloud({ root, web = true, persistent = false, registeredTestComputer = false, managedSandbox = false, officeTools = false, hostedWeb = false, cloudChats = true, onModelRequest, modelCompletion, testDenCallback } = {}) {
  if (officeTools && !managedSandbox) throw new Error("Office tools need the managed Cloud sandbox. Add --managed-sandbox.")
  if (registeredTestComputer && persistent) throw new Error("The registered test Computer requires a disposable Local Cloud profile.")
  if (process.env.OPENWORK_RUNTIME_DB?.trim()) throw new Error("Unset OPENWORK_RUNTIME_DB before launching isolated local computers.")
  if (usedDenHarness) throw new Error("Local Cloud can only boot once per Node process; Den's harness owns process-wide modules and configuration.")
  await rejectDotenv()
  const databaseUrl = mysqlUrl(process.env.DEN_API_TEST_MYSQL_URL || `mysql://root@${loopback}:3306`)
  const externalModel = localModelFromEnvironment()
  const modelId = externalModel?.id ?? testModelId
  const previousEnv = { ...process.env }
  const repository = await realpath(repo)
  if (!root) root = await mkdtemp(join(tmpdir(), "openwork-cloud-"))
  if (inside(repository, resolve(root))) throw new Error("Local Cloud state must be outside the repository.")
  await mkdir(root, { recursive: true, mode: 0o700 })
  root = await realpath(root)
  const info = await stat(root)
  if (inside(repository, root) || root === await realpath(homedir()) || root === await realpath(tmpdir()) ||
      !info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) {
    throw new Error("Local Cloud needs its own disposable directory (mode 0700, owned by this user, outside the repository).")
  }
  if (usedDenHarness) throw new Error("Another Local Cloud startup already owns this process.")
  usedDenHarness = true
  const state = persistent ? await openLocalState(root, modelId) : null
  const saved = state?.saved
  const runDirectory = persistent ? root : await mkdtemp(join(root, "local-cloud-"))
  const cleanups = state ? [state.close] : []
  let closing
  function close() {
    return closing ??= (async () => {
      const errors = []
      for (const stop of cleanups.reverse()) {
        try {
          await stop()
        } catch (error) {
          errors.push(error)
        }
      }
      for (const key of Object.keys(process.env)) delete process.env[key]
      Object.assign(process.env, previousEnv)
      if (errors.length) throw new AggregateError(errors, "One or more Local Cloud services did not close cleanly.")
    })()
  }

  let stage = "prepare the isolated launcher"
  try {
    for (const key of Object.keys(process.env)) if (!keepEnvironment.includes(key)) delete process.env[key]
    Object.assign(process.env, {
      DEN_API_TEST_MYSQL_URL: databaseUrl,
      DEN_API_TEST_DATABASE_PREFIX: "den_local_chat_",
      NODE_ENV: "development",
    })
    const [{ bootDen }, { startTestModel }, { startComputerBridge }, { startChatHost }] = await Promise.all([
      import("../../den-api/test/api/harness.ts"), import("./test-model.mjs"), import("./bridge.mjs"), import("./host.mjs"),
    ])
    const cellToken = token()
    const denToken = token()
    const computerToken = token()
    const bridgePort = await reservePort()
    const webPort = web ? saved?.webPort ?? await reservePort([bridgePort]) : null
    const webOrigin = webPort ? `http://${loopback}:${webPort}` : null

    stage = "start the offline test model"
    const model = externalModel ?? await startTestModel({ onRequest: onModelRequest, extend: modelCompletion })
    if (!externalModel) cleanups.push(() => model.close())
    stage = "boot isolated Den and MySQL"
    const testOrigin = "http://localhost:3005"
    const auth = saved?.auth ?? token()
    const encryption = saved?.encryption ?? token()
    const cookiePrefix = saved?.cookiePrefix ?? `openwork-den-${randomBytes(6).toString("hex")}`
    const den = await bootDen({ http: true, productionLike: false, localChatDatabase: state?.database, env: {
      BETTER_AUTH_SECRET: auth,
      DEN_DB_ENCRYPTION_KEY: encryption,
      DEN_AUTH_COOKIE_PREFIX: cookiePrefix,
      DEN_DEPLOYMENT: "cloud",
      DEN_OPENWORK_WEB_ENABLED: "true",
      DEN_DASHBOARDS_ENABLED: String(hostedWeb),
      ...(hostedWeb ? {
        DEN_APP_MCP_SERVERS_ENABLED: "true",
        DEN_ARTIFACT_STORAGE_BACKEND: "local",
        DEN_ARTIFACT_STORAGE_LOCAL_DIR: join(runDirectory, "artifact-storage"),
      } : {}),
      PROVISIONER_MODE: "stub",
      OPENWORK_CHAT_CELL_TOKEN: cellToken,
      OPENWORK_CHAT_DEN_TOKEN: denToken,
      OPENWORK_CHAT_MODEL_ID: modelId,
      ...(webOrigin ? {
        BETTER_AUTH_URL: webOrigin,
        DEN_BASE_URL: webOrigin,
        DEN_API_PUBLIC_URL: `${webOrigin}/api/den`,
        DEN_DESKTOP_DEN_BASE_URL: `${webOrigin}/api/den`,
        CORS_ORIGINS: `${testOrigin},${webOrigin}`,
        DEN_BETTER_AUTH_TRUSTED_ORIGINS: `${testOrigin},${webOrigin}`,
      } : {}),
    } })
    cleanups.push(() => den.close())
    const denUrl = await denOrigin(den)
    const callback = await testDenCallback?.({ denUrl, denToken })
    if (callback) cleanups.push(() => callback.close())

    stage = "start the workerd chat host"
    const host = await startChatHost({ root: runDirectory, env: {
      OPENWORK_CHAT_CELL_TOKEN: cellToken,
      OPENWORK_CHAT_DEN_URL: callback?.url ?? denUrl,
      OPENWORK_CHAT_DEN_TOKEN: denToken,
      OPENWORK_CHAT_COMPUTER_URL: `http://${loopback}:${bridgePort}`,
      OPENWORK_CHAT_COMPUTER_TOKEN: computerToken,
      OPENWORK_CHAT_MODEL_URL: model.url,
      OPENWORK_CHAT_MODEL_KEY: "local-no-key",
      OPENWORK_CHAT_MODEL_ID: modelId,
    } })
    cleanups.push(() => host.close())
    process.env.OPENWORK_CHAT_CELL_URL = host.url

    stage = "seed the disposable member and Web entitlement"
    const name = "Local Cloud Member"
    const email = saved?.email ?? `cloud-chat-${randomBytes(6).toString("hex")}@example.test`
    const password = saved?.password ?? `Local!2${randomBytes(15).toString("base64url")}`
    const originHeaders = { origin: webOrigin ?? testOrigin }
    if (!saved) requireOk(await den.request(null, "POST", "/api/auth/sign-up/email", {
      headers: originHeaders, body: { name, email, password },
    }), "Create local account")
    const signedIn = await den.request(null, "POST", "/api/auth/sign-in/email", {
      headers: originHeaders, body: { email, password },
    })
    const identity = requireOk(signedIn, "Sign in local account")
    if (!identity?.token || !identity.user?.id) throw new Error("Den did not issue a local member session.")
    const principal = {
      token: identity.token, userId: identity.user.id, email, name,
      cookie: signedIn.headers.get("set-cookie")?.split(";")[0]?.trim() ?? "",
    }
    if (saved && saved.userId !== principal.userId) throw new Error("The saved local profile does not match this account.")
    const { orgId, owner } = saved
      ? { orgId: saved.orgId, owner: { ...principal, memberId: await den.memberIdOf(principal, saved.orgId, email) } }
      : await den.createOrg(principal, "Local Cloud Chats")
    const request = den.as(owner, orgId)
    if (!saved) {
      if (cloudChats) requireOk(await den.setFeature(orgId, "cloudChats", true), "Enable Cloud chats locally")
      requireOk(await den.asPlatformAdmin("PUT", `/v1/admin/organizations/${orgId}/openwork-web-access`, {
        enabled: true, reason: "Isolated local Cloud chats run",
      }), "Grant complimentary Web access locally")
      requireOk(await request("POST", `/v1/members/${owner.memberId}/openwork-web`, { enabled: true }), "Assign Web access to the local member")
      await state?.save({ auth, encryption, cookiePrefix, email, password, userId: owner.userId, orgId, webPort })
    }
    const organization = requireOk(await request("POST", "/v1/me/active-organization", { organizationId: orgId }), "Select the local organization")

    stage = "start the loopback sandbox Computer bridge"
    const { getOrganizationFeatures } = await import("../../den-api/src/features.ts")
    const { getOpenWorkWebRuntimeAccess } = await import("../../den-api/src/openwork-web-runtime-access.ts")
    const bridge = await startComputerBridge({ root: registeredTestComputer ? runDirectory : root, owner: `${orgId}:${owner.userId}`, token: computerToken, port: bridgePort,
      async authorize() {
        const member = { userId: owner.userId }
        const features = await getOrganizationFeatures(orgId, member)
        return features.cloudChats && features.computers && (await getOpenWorkWebRuntimeAccess(orgId, member)).hasAccess
      },
    })
    cleanups.push(() => bridge.close())
    if (bridge.url !== `http://${loopback}:${bridgePort}`) throw new Error("The Computer bridge did not bind the reserved address.")

    let registered = null
    if (registeredTestComputer) {
      stage = "register the disposable Cloud chat test Computer"
      const { startRegisteredTestComputer } = await import("./local-registered.mjs")
      registered = await startRegisteredTestComputer({ root: runDirectory, denUrl, den, request, consent: true })
      cleanups.push(() => registered.close())
    }

    let managed = null
    if (managedSandbox) {
      stage = "configure the managed Cloud sandbox"
      const { startLocalManagedSandbox } = await import("./local-managed.mjs")
      managed = await startLocalManagedSandbox({ root, scope: `local-cloud-chat-${orgId}`, officeTools })
      cleanups.push(() => managed.close())
    }

    stage = "start the loopback Web dev app"
    let webHost = null
    if (webOrigin) {
      const { startLocalCloudWeb } = await import("./web-host.mjs")
      webHost = await startLocalCloudWeb({ denUrl, webOrigin, root: runDirectory, orgId, production: web === "production", hostedWeb })
      cleanups.push(() => webHost.close())
    }

    stage = "write the private local sign-in receipt"
    const receiptPath = join(runDirectory, "signin.json")
    const { writeConfig } = await import("../../../packages/cell-host/src/workerd-process.mjs")
    await writeConfig(receiptPath, JSON.stringify({
      denUrl, webUrl: webHost?.url ?? null, cloudChatsUrl: webHost?.cloudChatsUrl ?? null,
      signInUrl: webHost?.signInUrl ?? null, orgId, orgSlug: organization.activeOrgSlug,
      email, password, userId: owner.userId,
    }, null, 2) + "\n")
    return { root, runDirectory, url: host.url, den, denUrl, orgId, owner, bridge, registered, managed, host, model, modelId, web: webHost, request, receiptPath, close }
  } catch (error) {
    await close().catch(() => undefined)
    throw new Error(`Could not ${stage}.`, { cause: error })
  }
}

async function cli() {
  const { values } = parseArgs({ options: {
    root: { type: "string" }, "no-web": { type: "boolean" }, "registered-test-computer": { type: "boolean" },
    "managed-sandbox": { type: "boolean" }, "office-tools": { type: "boolean" }, "hosted-web": { type: "boolean" },
  } })
  const stop = Promise.withResolvers()
  process.once("SIGINT", stop.resolve)
  process.once("SIGTERM", stop.resolve)
  const cloud = await startLocalCloud({
    root: values.root, web: !values["no-web"], persistent: Boolean(values.root), registeredTestComputer: values["registered-test-computer"],
    managedSandbox: values["managed-sandbox"], officeTools: values["office-tools"], hostedWeb: values["hosted-web"],
  })
  try {
    if (cloud.web) console.log(`Open ${cloud.web.signInUrl} and use the disposable email and password from the private receipt.`)
    if (cloud.registered) console.log(`Registered test Computer: ${cloud.registered.label} (${cloud.registered.id})`)
    console.log(`Den API: ${cloud.denUrl}\nChat cell: ${cloud.url}\nComputer bridge: ${cloud.bridge.url}\nModel: ${cloud.model.url} (${cloud.modelId})\nPrivate sign-in receipt: ${cloud.receiptPath}\nCtrl-C (or SIGTERM) stops this run. Workerd and sandbox files remain in ${cloud.root}.`)
    await stop.promise
  } finally {
    await cloud.close()
    process.off("SIGINT", stop.resolve)
    process.off("SIGTERM", stop.resolve)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await cli()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
