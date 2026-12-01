import type { WorkbotOAuthReturn } from "../workbot/connect-return-schema.js"

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

export type ConnectCallbackFixLink = { label: string; href: string }

function safeFixLink(link: ConnectCallbackFixLink | undefined): ConnectCallbackFixLink | undefined {
  if (!link) return undefined
  try {
    return new URL(link.href).protocol === "https:" ? link : undefined
  } catch {
    return undefined
  }
}

export function connectorLogoUrl(serviceUrl: string | null | undefined): string | undefined {
  try {
    const url = new URL(serviceUrl?.trim() ?? "")
    const host = url.hostname
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return undefined
    if (/^[\d.]+$/.test(host) || host.includes(":") || !host.includes(".")) return undefined
    const apex = host.split(".").filter(Boolean).slice(-2).join(".")
    return `https://www.google.com/s2/favicons?sz=64&domain=${encodeURIComponent(apex)}`
  } catch {
    return undefined
  }
}

function statusIcon(glyph: string, serviceUrl: string | null | undefined): string {
  const logo = connectorLogoUrl(serviceUrl)
  return logo
    ? `<span class="status-icon has-logo" aria-hidden="true"><span class="glyph">${glyph}</span><img src="${escapeHtml(logo)}" alt="" width="24" height="24" decoding="async" referrerpolicy="no-referrer" onerror="this.parentElement.classList.remove('has-logo'); this.remove()"></span>`
    : `<span class="status-icon" aria-hidden="true"><span class="glyph">${glyph}</span></span>`
}

export function connectCallbackPage(input:
  | { ok: true; name: string; serviceUrl?: string | null; detail?: string; warning?: string }
  | { ok: false; name: string; serviceUrl?: string | null; message: string; referenceId?: string; fixLink?: ConnectCallbackFixLink; adminMustFix?: boolean }, workbotReturn?: WorkbotOAuthReturn & { connectionId: string }): string {
  const fixLink = input.ok ? undefined : safeFixLink(input.fixLink)
  const brand = workbotReturn ? "Workbot" : "OpenWork"
  const title = workbotReturn ? input.ok ? `Signed in to ${input.name}` : "Connection not verified" : input.ok ? "You're connected" : "Connection failed"
  const body = workbotReturn
    ? input.ok
      ? `<p>Return to Workbot to verify the connection.</p>`
      : `<div class="status-row failure">
          <span class="status-icon" aria-hidden="true">!</span>
          <span><strong>${escapeHtml(input.name)}</strong><small>Try Connect again in Workbot. If it still fails, ask an admin to review this app's permissions.</small></span>
        </div>`
    : input.ok
    ? `<div class="status-row success">
        ${statusIcon("✓", input.serviceUrl)}
        <span><strong>${escapeHtml(input.name)} is connected to OpenWork.</strong><small>${escapeHtml(input.detail ?? "Connection complete")}</small></span>
      </div>${input.warning ? `
      <div class="status-row warning" role="status">
        <span class="status-icon" aria-hidden="true">!</span>
        <span><strong>LiteLLM needs attention</strong><small>${escapeHtml(input.warning)}</small></span>
      </div>` : ""}
      <p>You can close this window and return to OpenWork.</p>`
    : `<div class="status-row failure">
        ${statusIcon("!", input.serviceUrl)}
        <span><strong>${escapeHtml(input.name)}</strong><small>${escapeHtml(input.message)}</small></span>
      </div>
      ${fixLink ? `<p><a class="fix-link" href="${escapeHtml(fixLink.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(fixLink.label)}</a></p>` : ""}
      ${input.referenceId ? `<p class="reference">Diagnostic reference: <code>${escapeHtml(input.referenceId)}</code></p>` : ""}
      <p>${input.adminMustFix
        ? "Trying again won't help until your admin changes a setting. They can see what went wrong in OpenWork. You can close this window."
        : "Return to OpenWork to try connecting again. You can close this window."}</p>`
  const completion = workbotReturn ? JSON.stringify({ type: "openwork:connection-result", requestId: workbotReturn.requestId, connectionId: workbotReturn.connectionId, ok: input.ok }).replace(/</g, "\\u003c") : null
  const returnUrl = workbotReturn ? new URL(workbotReturn.returnPath, workbotReturn.origin).toString() : null
  const targetOrigin = workbotReturn ? JSON.stringify(workbotReturn.origin).replace(/</g, "\\u003c") : null
  return callbackPageShell({
    title,
    brand,
    workbot: Boolean(workbotReturn),
    alert: !input.ok,
    body: `${body}
      ${returnUrl ? `<p><a href="${escapeHtml(returnUrl)}">Return to Workbot</a></p>` : ""}`,
    script: completion ? `<script>if (window.opener) { window.opener.postMessage(${completion}, ${targetOrigin}); window.close(); }</script>` : "",
  })
}

export function connectConfirmationPage(input: {
  name: string
  serviceUrl?: string | null
  accountEmail: string
  organizationName: string
  fields: { code: string; state: string; iss?: string; confirm: string }
}, workbotReturn?: WorkbotOAuthReturn & { connectionId: string }): string {
  const brand = workbotReturn ? "Workbot" : "OpenWork"
  const hidden = Object.entries(input.fields)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`)
    .join("")
  return callbackPageShell({
    title: "Confirm this connection",
    brand,
    workbot: Boolean(workbotReturn),
    alert: false,
    body: `<div class="status-row">
        ${statusIcon("→", input.serviceUrl)}
        <span><strong>${escapeHtml(input.name)}</strong><small>Will be connected to ${escapeHtml(input.accountEmail)} in ${escapeHtml(input.organizationName)}</small></span>
      </div>
      <p>Continue only if you started this connection from ${brand} with that account. Otherwise, close this window.</p>
      <form method="get">${hidden}<button class="confirm-button" type="submit">Continue</button></form>`,
    script: "",
  })
}

function callbackPageShell(page: { title: string; brand: string; workbot: boolean; alert: boolean; body: string; script: string }): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light">
    <title>${escapeHtml(page.title)} — ${page.brand}</title>
    <style>
      :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; --dls-surface: #ffffff; --dls-border: #e5e7eb; --dls-text-primary: #011627; --dls-text-secondary: #667085; --dls-hover: #f2f4f7; }
      * { box-sizing: border-box; }
      body { min-height: 100vh; min-height: 100dvh; margin: 0; display: grid; place-items: center; padding: 64px 24px; color: var(--dls-text-primary); background: var(--dls-surface); }
      body::before { position: fixed; inset: 0; z-index: -1; content: ""; background-image: radial-gradient(circle, #011627 .7px, transparent .8px); background-size: 5px 5px; opacity: .1; mask-image: radial-gradient(ellipse at center, transparent 20%, black); }
      main { width: min(100%, 720px); padding: 56px 64px 64px; border: 1px solid var(--dls-border); border-radius: 24px; background: var(--dls-surface); }
      .brand { display: flex; align-items: center; gap: 10px; font-size: 15px; font-weight: 600; letter-spacing: -.025em; }
      .brand svg { width: 26px; height: 26px; flex: 0 0 auto; }
      h1 { margin: 56px 0 0; font-size: 38px; font-weight: 600; line-height: 46px; letter-spacing: -.03em; }
      p { margin: 24px 0 0; color: var(--dls-text-secondary); font-size: 15px; line-height: 23px; }
      .status-row { margin-top: 36px; display: flex; align-items: center; gap: 12px; padding: 14px 16px; border: 1px solid var(--dls-border); border-radius: 12px; }
      .status-row > span:last-child { min-width: 0; display: grid; gap: 3px; }
      .status-row strong { font-size: 15px; font-weight: 500; line-height: 22px; overflow-wrap: anywhere; }
      .status-row small { color: var(--dls-text-secondary); font-size: 13px; line-height: 20px; overflow-wrap: anywhere; }
      .status-icon { flex: 0 0 auto; width: 32px; height: 32px; display: grid; place-items: center; border-radius: 8px; color: var(--dls-text-secondary); background: var(--dls-hover); font-size: 17px; }
      .status-row .status-icon.has-logo { position: relative; width: 40px; height: 40px; border: 1px solid var(--dls-border); border-radius: 10px; background: var(--dls-surface); }
      .has-logo img { width: 24px; height: 24px; border-radius: 5px; object-fit: contain; }
      .has-logo .glyph { position: absolute; right: -6px; bottom: -6px; width: 18px; height: 18px; display: grid; place-items: center; border: 2px solid var(--dls-surface); border-radius: 999px; color: #ffffff; background: #011627; font-size: 10px; font-weight: 600; line-height: 1; }
      .failure .has-logo .glyph { border-color: #fef2f2; background: #b42318; }
      .failure { border-color: #fecaca; background: #fef2f2; }
      .failure .status-icon { color: #b42318; background: #fee2e2; }
      .warning { margin-top: 12px; border-color: #fde68a; background: #fffbeb; }
      .warning .status-icon { color: #b45309; background: #fef3c7; }
      .reference { margin-top: 18px; font-size: 13px; }
      .fix-link { color: var(--dls-text-primary); font-weight: 500; text-underline-offset: .2em; }
      code { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; user-select: all; }
      .confirm-button { margin-top: 24px; padding: 10px 18px; border: 0; border-radius: 10px; color: #ffffff; background: #011627; font: inherit; font-size: 15px; font-weight: 500; cursor: pointer; }
      .confirm-button:focus-visible { outline: 2px solid #011627; outline-offset: 2px; }
      @media (max-width: 640px) { main { padding: 40px 32px 48px; } h1 { margin-top: 40px; font-size: 30px; line-height: 38px; } }
      @media (max-width: 380px) { body { padding: 32px 16px; } main { padding: 32px 24px; } }${page.workbot ? `
      .workbot-callback { --text-sm: 0.8125rem; --text-xl: 1.25rem; --spacing: 0.25rem; width: min(100%, 32rem); padding: calc(var(--spacing) * 6); }
      .workbot-callback h1 { margin-top: calc(var(--spacing) * 6); font-size: var(--text-xl); line-height: 1.4; letter-spacing: -.015em; overflow-wrap: anywhere; }
      .workbot-callback p { margin-top: calc(var(--spacing) * 4); font-size: var(--text-sm); line-height: 1.5; }
      .workbot-callback .brand, .workbot-callback .status-row strong { font-size: var(--text-sm); }
      .workbot-callback .status-row { margin-top: calc(var(--spacing) * 4); padding: calc(var(--spacing) * 3); }
      .workbot-callback a { color: var(--dls-text-primary); text-underline-offset: .2em; }` : ""}
    </style>
  </head>
  <body>
    <main${page.workbot ? ' class="workbot-callback"' : ""} role="${page.alert ? "alert" : "status"}" aria-live="${page.alert ? "assertive" : "polite"}">
      <div class="brand"><svg aria-hidden="true"
  xmlns="http://www.w3.org/2000/svg"
  viewBox="0 0 834 649"
  fill="none"
>
  <path
    fill="#011627"
    d="M445.095 7.09371C465.376 6.15629 479.12 14.7057 495.962 24.2006L526.535 41.3366L562.91 61.6421C572.209 66.8088 584.43 72.9805 592.216 79.7283C605.112 90.9218 613.007 107.518 613.57 124.621C613.997 137.564 613.785 151.186 613.771 164.285L613.743 233.167L613.724 302.115C613.724 328.043 615.147 351.097 609.112 376.5C602.601 403.733 589.274 428.855 570.372 449.495C549.311 472.84 531.218 480.587 504.269 495.433L435.717 533.297L369.268 570.017C349.148 581.007 338.445 590.166 314.978 591.343C295.336 592.765 280.624 583.434 264.332 574.332L231.209 555.796L197.159 536.707C188.064 531.606 176.78 525.84 169.138 519.247C155.537 507.509 147.236 489.12 146.689 471.221C146.261 457.224 146.479 442.102 146.479 427.951L146.495 345.546L146.52 273.548C146.53 254.27 145.49 230.956 149.51 212.464C154.532 189.864 165.167 168.888 180.427 151.489C188.245 142.605 197.223 134.814 207.121 128.324C220.854 119.307 239.559 109.953 254.414 101.931L324.032 63.8708L377.708 34.3028C389.942 27.4909 403.011 19.8636 415.79 14.2429C424.983 10.1982 434.435 8.96958 445.095 7.09371Z"
  />
  <path
    fill="#FFFFFF"
    d="M551.317 90.4398C557.678 89.5674 565.764 91.1466 571.495 93.8628C579.57 97.6845 585.756 104.611 588.643 113.063C593.053 125.734 591.473 156.67 591.443 171.112L591.314 249.733L591.238 310.947C591.227 325.186 591.691 340.89 590.054 354.92C588.069 370.594 583.473 385.826 576.46 399.982C555.363 442.986 527.973 455.45 488.286 477.122L422.355 513.332L365.248 544.928C353.229 551.61 337.931 561.062 325.256 565.404C303.927 570.03 288.668 560.584 286.41 537.983C285.155 525.413 285.813 512.071 285.819 499.363L285.877 428.201L285.838 335.271C285.834 319.126 284.849 293.286 287.551 278.43C291.03 259.848 299.063 242.413 310.931 227.699C318.408 218.335 327.295 210.186 337.275 203.548C346.99 197.101 362.755 189.212 373.491 183.383L431.093 151.71L500.183 113.742C508.673 109.063 517.232 104.321 525.662 99.5446C534.307 94.6455 540.968 91.4752 551.317 90.4398Z"
  />
  <path
    fill="#011627"
    d="M500.082 178.001C526.778 177.772 523.894 205.211 523.884 223.719L523.898 262.499L523.914 317.09C523.91 328.358 524.422 343.13 522.698 354.018C520.708 366.296 516.186 378.028 509.412 388.459C503.656 397.432 496.335 405.297 487.795 411.689C481.432 416.447 474.925 419.72 467.987 423.536L442.835 437.398L405.739 457.871C398 462.106 386.024 469.486 377.74 471.261L377.429 471.295C371.837 471.855 366.369 470.989 361.995 467.199C353.196 459.977 353.708 447.985 353.675 437.935C353.658 432.922 353.668 427.909 353.67 422.896L353.695 376.464L353.657 326.944C353.647 313.866 353.091 297.438 355.615 284.836C358.159 272.209 363.878 260.447 372.266 250.342C376.745 244.958 381.997 240.295 387.801 236.377C393.985 232.272 401.996 228.073 408.612 224.459L440.329 207.201L468.44 191.684C477.65 186.588 489.038 179.021 500.082 178.001Z"
  />
  <path
    fill="#FFFFFF"
    d="M500.225 291.464L500.59 291.556C501.213 292.643 501.002 340.865 500.638 345.536C500.306 350.339 499.443 355.09 498.065 359.703C494.788 370.842 488.588 380.902 480.112 388.834C472.165 396.184 462.79 400.931 453.37 406.067L431.052 418.227L377.328 447.628L376.894 447.414C376.568 445.467 376.757 441.034 376.763 438.896L376.794 421.911C376.893 401.013 376.885 380.115 376.77 359.217C382.142 355.849 390.96 351.452 396.691 348.372L427.925 331.276L469.656 308.362C479.711 302.761 490.055 296.768 500.225 291.464Z"
  />
  <path
    fill="#FFFFFF"
    d="M497.337 201.62C500.344 201.36 500.962 203.237 501.131 205.91C501.599 213.274 501.389 220.747 501.367 228.135L501.431 265.103C460.969 287.74 420.329 310.058 379.523 332.068L376.452 333.794C376.365 312.962 373.253 285.726 386.024 268.182C393.365 258.104 404.145 253.143 414.788 247.296L441.211 232.769L476.823 212.874C483.353 209.216 490.623 204.921 497.337 201.62Z"
  />
  <path
    fill="#FFFFFF"
    d="M443.216 29.48C452.02 29.0815 460.018 30.0261 467.903 34.1434C489.625 45.4892 510.693 58.4477 532.373 69.8693C514.905 78.2946 493.564 90.995 476.372 100.542L386.895 149.628C376.357 155.498 365.774 161.287 355.148 166.992C337.373 176.588 322.776 183.695 307.595 197.464C287.772 215.608 273.675 239.14 267.014 265.17C262.116 284.284 262.909 298.302 262.917 317.836L262.939 357.47L262.926 471.524L262.961 530.447C262.98 532.198 263.562 543.941 263.164 544.751L262.58 544.549L215.582 518.061C189.232 503.261 169.189 495.747 169.845 460.795C170.068 448.934 169.804 435.617 169.812 423.605L169.831 344.391L169.818 269.769C169.814 254.383 168.977 231.859 171.873 217.311C175.825 198.048 184.641 180.127 197.478 165.236C204.056 157.596 211.686 150.929 220.143 145.432C231.916 137.708 249.246 128.979 262.061 121.995L328.787 85.3185L391.28 50.97C401.594 45.3095 412 39.3027 422.528 34.3441C428.812 31.3849 436.148 30.2484 443.216 29.48Z"
  />
</svg><span>${page.brand}</span></div>
      <h1>${escapeHtml(page.title)}</h1>
      ${page.body}
    </main>
    ${page.script}
  </body>
</html>`
}
