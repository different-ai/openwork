import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const app = fileURLToPath(new URL("../../../../apps/app/", import.meta.url))
const signInPath = "/local-cloud-sign-in"
const scriptPath = `${signInPath}.js`
const chatPath = "/cloud-chats"

const page = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Local OpenWork Cloud</title></head>
<body style="font: 16px/1.5 system-ui; max-width: 30rem; margin: 4rem auto; padding: 0 1rem; color-scheme: light dark">
<main><h1>Sign in to Local OpenWork Cloud</h1>
<p>Use the disposable email and password in the private sign-in receipt shown by the launcher. Do not use your real OpenWork credentials.</p>
<form method="post">
  <p><label>Email<br><input name="email" type="email" autocomplete="username" required></label></p>
  <p><label>Password<br><input name="password" type="password" autocomplete="current-password" required></label></p>
  <button value="web" disabled>Open Cloud chats</button>
  <button value="desktop" disabled>Prepare Desktop sign-in</button>
</form>
<p id="status" role="status"></p><p><a id="desktop" hidden>Open the isolated Desktop session</a></p>
<p>Use a separate Desktop profile; the handoff switches that profile's Cloud server.</p>
</main><script type="module" src="${scriptPath}"></script></body></html>`

function signInScript(orgId) {
  return `
const orgId = ${JSON.stringify(orgId)};
const form = document.querySelector('form');
const status = document.querySelector('#status');
const desktop = document.querySelector('#desktop');
const buttons = Array.from(form.querySelectorAll('button'));
async function post(path, data, token) {
  const response = await fetch(path, {
    method: 'POST', redirect: 'error', headers: {
      'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}),
    }, body: JSON.stringify(data),
  });
  if (!response.ok) throw new Error();
  return response.json();
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  buttons.forEach(button => button.disabled = true);
  desktop.hidden = true;
  desktop.removeAttribute('href');
  status.textContent = 'Signing in…';
  try {
    const fields = new FormData(form);
    const signedIn = await post('/api/auth/sign-in/email', { email: fields.get('email'), password: fields.get('password') });
    if (typeof signedIn.token !== 'string' || !signedIn.token) throw new Error();
    const organization = await post('/api/den/v1/me/active-organization', { organizationId: orgId }, signedIn.token);
    if (organization.activeOrgId !== orgId) throw new Error();
    form.reset();
    if (event.submitter?.value === 'desktop') {
      const grant = await post('/api/den/v1/auth/desktop-handoff', { desktopScheme: 'openwork' }, signedIn.token);
      const link = new URL(grant.openworkUrl);
      if (link.protocol !== 'openwork:') throw new Error();
      desktop.href = link.href;
      desktop.hidden = false;
      status.textContent = 'This single-use sign-in link expires in five minutes.';
      return;
    }
    const origin = new URL(location.origin);
    origin.hostname = 'localhost';
    localStorage.setItem('openwork.den.baseUrl', location.origin);
    localStorage.setItem('openwork.den.sessionOrigin', origin.origin);
    localStorage.setItem('openwork.den.authToken', signedIn.token);
    localStorage.setItem('openwork.den.activeOrgId', orgId);
    localStorage.setItem('openwork.den.activeOrgSlug', organization.activeOrgSlug);
    localStorage.setItem('openwork.den.activeOrgName', 'Local Cloud Chats');
    location.replace(new URLSearchParams(location.search).get('normalRoute') === '1' ? '/session' : ${JSON.stringify(chatPath)});
  } catch {
    status.textContent = 'Could not sign in. Use the receipt for this run and check that the launcher is still running.';
  } finally {
    buttons.forEach(button => button.disabled = false);
  }
});
buttons.forEach(button => button.disabled = false);
`
}

function loopbackOrigin(value) {
  const url = new URL(value)
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || value !== url.origin) throw new Error("The Web host only accepts explicit loopback HTTP origins.")
  return url
}

function handoffPlugin(origin, orgId, dashboard) {
  const script = signInScript(orgId)
  return {
    name: "openwork-local-cloud-handoff",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.headers.host !== origin.host) return void res.writeHead(421).end()
        const url = new URL(req.url, origin)
        if (dashboard && req.method === 'GET' && url.pathname.startsWith('/dashboard/')) {
          res.writeHead(302, { location: new URL(url.pathname + url.search, dashboard).href, 'cache-control': 'no-store' })
          return res.end()
        }
        const isPage = url.pathname === signInPath || (url.pathname === "/" && url.searchParams.get("desktopAuth") === "1")
        const isScript = url.pathname === scriptPath
        if (!isPage && !isScript) return next()
        if (req.method !== "GET") return void res.writeHead(405).end()
        res.writeHead(200, {
          "Content-Type": isPage ? "text/html; charset=utf-8" : "application/javascript; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        }).end(isPage ? page : script)
      })
    },
  }
}

async function prepareWeb(root, origin) {
  const resolveInApp = createRequire(join(app, "package.json"))
  const viteDirectory = dirname(resolveInApp.resolve("vite/package.json"))
  const { build, createServer, preview } = await import(pathToFileURL(join(viteDirectory, "dist/node/index.js")).href)
  Object.assign(process.env, {
    VITE_DEN_BASE_URL: origin.origin,
    VITE_DEN_API_BASE_URL: "/api/den",
    VITE_DEN_REQUIRE_SIGNIN: "true",
    VITE_OPENWORK_FORCE_ENV_SETTINGS: "1",
    VITE_OPENWORK_DEPLOYMENT: "web",
    VITE_OPENWORK_POSTHOG_KEY: "",
    VITE_OPENWORK_SENTRY_DSN: "",
  })
  const options = { root: app, configFile: join(app, "vite.config.ts"), envFile: false, cacheDir: join(root, "vite-cache") }
  const release = { ...options, logLevel: "error", build: { outDir: join(root, "built-web"), emptyOutDir: false } }
  return { build, createServer, preview, release, options }
}

export async function buildLocalCloudWeb({ webOrigin, root }) {
  const { build, release } = await prepareWeb(root, loopbackOrigin(webOrigin))
  await build(release)
}

const hostedWebMarker = {
  name: "openwork-local-hosted-web",
  async configureServer(server) {
    const { MCP_APP_SANDBOX_PROXY_HTML, mcpAppSandboxPageHeaders } = await import("../../../../apps/server/src/mcp-app-sandbox.ts")
    server.middlewares.use((req, res, next) => {
      const url = new URL(req.url, "http://localhost")
      if (req.method !== "GET" || url.pathname !== "/mcp-apps/sandbox.html") return next()
      res.writeHead(200, mcpAppSandboxPageHeaders(url.searchParams)).end(MCP_APP_SANDBOX_PROXY_HTML)
    })
  },
  transformIndexHtml: () => [{ tag: "script", injectTo: "head-prepend", children: "window.__OPENWORK_GATEWAY__ = { version: 1 }" }],
}

export async function startLocalCloudWeb({ denUrl, denWebUrl, webOrigin, root, orgId, production = false, prebuilt = false, hostedWeb = false }) {
  const origin = loopbackOrigin(webOrigin)
  const target = loopbackOrigin(denUrl).origin
  process.env.OPENWORK_DEV_HEADLESS_DEN_API_TARGET = target
  const { build, createServer, preview, release, options } = await prepareWeb(root, origin)
  const handoff = handoffPlugin(origin, orgId, denWebUrl ? loopbackOrigin(denWebUrl) : null)
  const addresses = { url: origin.origin, cloudChatsUrl: new URL(chatPath, origin).href, signInUrl: new URL(signInPath, origin).href }
  if (production) {
    if (!prebuilt) await build(release)
    const server = await preview({
      ...release,
      plugins: [{ name: handoff.name, configurePreviewServer: handoff.configureServer }],
      preview: {
        host: origin.hostname, port: Number(origin.port), strictPort: true, cors: false,
        proxy: {
          "/api/auth": { target, changeOrigin: true },
          "/api/den": { target, changeOrigin: true, rewrite: path => path.replace(/^\/api\/den(?=\/|\?|$)/, "") || "/" },
        },
      },
    })
    return { ...addresses, close: () => new Promise(resolve => server.httpServer.close(resolve)) }
  }
  const server = await createServer({
    ...options,
    plugins: [{ ...handoff, enforce: "pre" }, ...(hostedWeb ? [hostedWebMarker] : [])],
    server: {
      host: origin.hostname,
      port: Number(origin.port),
      strictPort: true,
      cors: false,
      headers: {
        "Content-Security-Policy": `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws://${origin.host}; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
        "Referrer-Policy": "no-referrer",
      },
      proxy: { "/api/auth": { target, changeOrigin: true } },
    },
  })
  try {
    await server.listen()
  } catch (error) {
    await server.close().catch(() => undefined)
    throw error
  }
  return { ...addresses, close: () => server.close() }
}
