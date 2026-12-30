import { providerServer } from "./http.mjs"
import { setTimeout as delay } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { chromium } from "playwright-core"
import { createProvider } from "../../../../packages/module-host/backend/index.mjs"
import release from "./provider/backend.json" with { type: "json" }
import { guide, guidePage } from "./guide.mjs"

const viewport = { width: 960, height: 570 }
const keys = new Set(["Backspace", "Enter", "Tab", "Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End"])
function address(value, site) {
  if (typeof value !== "string" || value.length > 2048) throw new Error("Invalid address")
  const url = new URL(value, site)
  if (url.origin !== site || url.protocol !== "https:" || url.username || url.password) throw new Error("Outside the reviewed site")
  return url
}

async function newTab(browser, site) {
  const context = await browser.newContext({ viewport, serviceWorkers: "block", acceptDownloads: false, permissions: [] })
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(8_000)
    context.on("page", popup => { if (popup !== page) void popup.close().catch(() => {}) })
    await context.routeWebSocket("**/*", socket => socket.close())
    await context.route("**/*", async route => {
      const request = route.request()
      try {
        const url = address(request.url(), site)
        if (request.method() !== "GET" || request.redirectedFrom()) return route.abort()
        if (site !== guide) {
          // Chromium can follow redirects before the next route callback.
          const response = await route.fetch({ maxRedirects: 0, timeout: 8000 })
          try {
            if (response.status() >= 300 && response.status() < 400) return await route.abort()
            return await route.fulfill({ response })
          } finally {
            await response.dispose()
          }
        }
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: guidePage(url.pathname) })
      } catch { return route.abort().catch(() => {}) }
    })
    await page.goto(site, { waitUntil: "domcontentloaded" })
    return { context, page }
  } catch (error) {
    await context.close()
    throw error
  }
}

async function input(page, site, event) {
  switch (event.type) {
    case "back": return page.goBack({ waitUntil: "domcontentloaded" })
    case "forward": return page.goForward({ waitUntil: "domcontentloaded" })
    case "reload": return page.reload({ waitUntil: "domcontentloaded" })
    case "visit": return page.goto(address(event.url, site).href, { waitUntil: "domcontentloaded" })
    case "click": {
      const { x, y } = event
      if ([x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
        return page.mouse.click(x * viewport.width, y * viewport.height)
      }
      break
    }
    case "wheel": if (Number.isFinite(event.delta)) return page.mouse.wheel(0, Math.min(600, Math.max(-600, event.delta)))
      break
    case "key":
      if (keys.has(event.key)) return page.keyboard.press(event.key)
      if (typeof event.key === "string" && /^[^\p{Cc}\p{Cf}]$/u.test(event.key)) return page.keyboard.insertText(event.key)
      break
  }
  throw new Error("Invalid browser input")
}

/** One browser context per member of this single-organization binding. */
export async function startBrowser({ organizationId, token, executablePath, port = 0, site = guide }) {
  if (address(site, site).origin !== site) throw new Error("Set one exact HTTPS origin without a path.")
  const tabs = new Map()

  function releaseSoon(id, entry) {
    clearTimeout(entry.timer)
    if (entry.viewers) return
    entry.timer = setTimeout(() => {
      tabs.delete(id)
      void entry.tab.then(tab => tab.context.close()).catch(() => {})
    }, 45_000)
    entry.timer.unref()
  }

  async function get(id) {
    if (!tabs.has(id)) {
      if (tabs.size >= 8) throw new Error("All browser slots occupied")
      tabs.set(id, { tab: newTab(browser, site), viewers: 0 })
    }
    const entry = tabs.get(id)
    try {
      const { page } = await entry.tab
      releaseSoon(id, entry)
      return { page, entry }
    } catch (error) {
      tabs.delete(id)
      throw error
    }
  }

  const provider = createProvider({
    token, organizationId, descriptor: release.descriptor,
    functions: {
      async describeTab(_, { actor }) {
        const { page } = await get(actor.memberId)
        return { title: await page.title(), url: address(page.url(), site).href, site }
      },
    },
    channels: {
      async viewport({ actor, mode, signal }) {
        const { page, entry } = await get(actor.memberId)
        signal.throwIfAborted()
        if (mode === "control") {
          if (entry.control) throw new Error("Already controlled")
          entry.control = true
        }
        clearTimeout(entry.timer)
        entry.viewers++
        signal.addEventListener("abort", () => {
          if (mode === "control") entry.control = false
          entry.viewers--
          releaseSoon(actor.memberId, entry)
        }, { once: true })
        return {
          async next(active) {
            await delay(110, undefined, { signal: active })
            address(page.url(), site)
            return page.screenshot({ type: "jpeg", quality: 84 })
          },
          async send(event, active) {
            active.throwIfAborted()
            if (mode !== "control") throw new Error("View only")
            await input(page, site, event)
          },
        }
      },
    },
    machines: {
      async tab({ actor, operation }) {
        const file = "/shared/page.txt"
        const read = operation.op === "execute" ? operation.call : undefined
        if (operation.op === "file" ? operation.path !== file : read.tool !== "read" || read.input.path !== file) {
          throw new Error("Only page.txt is available")
        }
        const { page } = await get(actor.memberId)
        const text = [await page.title(), address(page.url(), site).href, await page.locator("body").innerText()].join("\n")
        if (!read) return Buffer.from(text)
        const start = (read.input.offset ?? 1) - 1
        const lines = text.split("\n").slice(start, start + (read.input.limit ?? 2000)).join("\n")
        return { output: lines.slice(0, 7600), truncated: lines.length > 7600 }
      },
    },
  })

  const browser = await chromium.launch({ headless: true, executablePath, chromiumSandbox: true, args: ["--use-mock-keychain"] })
  const server = providerServer(provider)
  const close = async () => {
    provider.close()
    server.closeAllConnections()
    server.close()
    for (const tab of tabs.values()) clearTimeout(tab.timer)
    await browser.close()
  }
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject)
      server.listen(port, "127.0.0.1", resolve)
    })
    return { origin: "http://127.0.0.1:" + server.address().port, close }
  } catch (error) {
    await close()
    throw error
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { BROWSER_ORG: organizationId, BROWSER_TOKEN: token, OPENWORK_TEST_CHROMIUM: executablePath } = process.env
  if (!organizationId || !token || !executablePath) throw new Error("Set BROWSER_ORG, BROWSER_TOKEN and OPENWORK_TEST_CHROMIUM.")
  const server = await startBrowser({ organizationId, token, executablePath, port: Number(process.env.PORT || 4327), site: process.env.BROWSER_SITE })
  console.log("Browser Lab listening on " + server.origin)
  process.once("SIGINT", server.close)
  process.once("SIGTERM", server.close)
}
