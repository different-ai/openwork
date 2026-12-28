import { chromium } from "playwright-core"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"

export async function browserFor(t, { microphone } = {}) {
  const executablePath = process.env.OPENWORK_TEST_CHROMIUM || (process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined)
  const browser = await chromium.launch({
    executablePath, headless: true, chromiumSandbox: true,
    args: [...(microphone ? ["--disable-features=AudioServiceOutOfProcess", "--use-file-for-fake-audio-capture=" + microphone] : []),
      "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--use-mock-keychain"],
  })
  t.after(() => browser.close())
  return browser
}

export async function open(browser, url, secret, phone = false) {
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1250, height: 854 } })
  page.setDefaultTimeout(8_000)
  page.on("pageerror", error => console.error(error.message))
  await page.goto(url + (url.includes("#") ? "&" : "#") + "key=" + encodeURIComponent(secret))
  return page
}

export async function shot(page, name) {
  if (!process.env.OPENWORK_EVIDENCE_DIR) return
  await mkdir(process.env.OPENWORK_EVIDENCE_DIR, { recursive: true })
  await page.screenshot({ path: join(process.env.OPENWORK_EVIDENCE_DIR, name + ".png"), fullPage: true })
}
