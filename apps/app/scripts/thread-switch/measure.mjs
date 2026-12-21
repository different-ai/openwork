import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { startFixtures } from "./fixtures.mjs";

function observe() {
  const viewport = () => document.querySelector("[data-thread-scroll]");
  const tab = (id) => document.querySelector('[data-session-tab-id="ses_' + id + '"]');
  const rows = () => [...(viewport()?.querySelectorAll("[data-message-id]") ?? [])];
  const marker = (id, index) => id + " message " + String(index).padStart(3, "0");
  const find = (id, index) => rows().find((row) => row.textContent.includes(marker(id, index)));
  const top = (row) => row.getBoundingClientRect().top - viewport().getBoundingClientRect().top;
  function inView(element, bounds) {
    if (!element || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const rect = element.getBoundingClientRect();
    return rect.height > 0 && rect.width > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom
      && rect.right > bounds.left && rect.left < bounds.right;
  }
  const tick = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const longTasks = [];
  const writes = [];
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = function (...args) {
    const start = performance.now();
    try {
      return original.apply(this, args);
    } finally {
      writes.push(performance.now() - start);
    }
  };
  let armed, pending;
  let mounts = 0;
  new MutationObserver((events) => {
    for (const e of events)
      for (const node of e.addedNodes)
        if (node.nodeType === 1)
          mounts += Number(node.matches("[data-message-id]")) + node.querySelectorAll("[data-message-id]").length;
  }).observe(document, { childList: true, subtree: true });
  new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((e) => e.duration))).observe({
    type: "longtask",
  });
  let started, down;
  document.addEventListener(
    "pointerdown",
    (event) => {
      down = event.timeStamp;
    },
    true,
  );
  document.addEventListener(
    "click",
    (event) => {
      started = event.timeStamp;
      if (armed) {
        mounts = writes.length = longTasks.length = 0;
        pending = window.probe.sample(...armed);
        armed = undefined;
      }
    },
    true,
  );
  window.probe = {
    status: () => ({
      text: document.body.innerText.slice(0, 500),
      tabs: [...document.querySelectorAll("[data-session-tab-id]")].map((el) => el.dataset.sessionTabId),
      rows: rows()
        .map((row) => row.textContent.slice(0, 22))
        .slice(-10),
      input: [...document.querySelectorAll("textarea,[contenteditable=true]")].map((e) => e.outerHTML.slice(0, 100)),
      viewport: viewport()?.clientHeight,
      scale: devicePixelRatio,
      visible: document.visibilityState,
    }),
    arm(...args) {
      armed = args;
      pending = undefined;
    },
    result() {
      if (!pending) throw Error("Click missed the sidebar");
      return pending;
    },
    offset() {
      const el = find("L", 400);
      return el ? top(el) : null;
    },
    draft() {
      const editor = document.querySelector("[contenteditable=true]");
      editor.focus();
      window.typed = new Promise((resolve) => {
        const timeout = setTimeout(() => resolve({ error: "timeout", length: editor.textContent.length }), 500);
        editor.addEventListener(
          "beforeinput",
          async (e) => {
            await tick();
            clearTimeout(timeout);
            resolve({ ms: performance.now() - e.timeStamp, length: editor.textContent.length });
          },
          { once: true },
        );
      });
    },
    aim(id) {
      started = down = null;
      const el = tab(id);
      if (!el) throw Error("Missing sidebar row " + id);
      el.scrollIntoView({ block: "nearest" });
      const rect = el.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    },
    async position(id, index) {
      for (let i = 0; i < 150; i++) {
        const view = viewport();
        const target = find(id, index);
        const offset = target && top(target);
        if (target && Math.abs(offset + 36) <= 1) {
          await tick();
          if (target.isConnected && Math.abs(top(target) + 36) <= 1) return top(target);
          continue;
        }
        const samples = rows()
          .map((row) => [row, Number(row.textContent.match(/message (\d+)/)?.[1])])
          .filter(([, n]) => n);
        const [nearest, n] = samples.sort((a, b) => Math.abs(a[1] - index) - Math.abs(b[1] - index))[0] ?? [];
        if (nearest) {
          view.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 }));
          view.scrollTop += top(nearest) + 36 + Math.max(-4000, Math.min(4000, (index - n) * 55));
        }
        await tick();
        await tick();
      }
      throw Error("Cannot position " + marker(id, index));
    },
    async sample(id, index, manual, windowMs, diagnostic) {
      const result = { id, index, manual, peak: null, blank: 0, missing: 0, wrong: 0, bottom: 0, frames: 0, gap: 0 };
      const timeout = performance.now() + 6000;
      let last,
        end,
        grown = false,
        injected = false;
      while (performance.now() < timeout) {
        await tick();
        if (started == null) continue;
        const now = performance.now();
        const time = now - started;
        result.frames++;
        result.gap = Math.max(result.gap, now - (last ?? started));
        last = now;
        const selected = tab(id)?.dataset.sessionTabActive === "true";
        if (selected) result.selected ??= time;
        const view = viewport();
        if (selected && result.readable == null) {
          const bounds = view?.getBoundingClientRect();
          const skeleton = view?.querySelector("[data-thread-skeleton]");
          const indicator = view?.querySelector("[data-thread-loading-visual] svg");
          if (bounds && inView(skeleton, bounds)) result.skeleton ??= time;
          else if (!bounds || (!inView(indicator, bounds) && !rows().some((node) => inView(node, bounds)))) {
            result.blank++;
            result.firstBlank ??= time;
          }
        }
        const row = find(id, index);
        if (diagnostic === "positive" && result.correct && !injected) {
          injected = true;
          const old = view.scrollTop;
          view.scrollTop += 48;
          requestAnimationFrame(() => {
            view.scrollTop = old;
          });
        }
        if (diagnostic === "growth" && result.correct && !grown && time > result.correct + 200) {
          grown = true;
          const previous = find(id, index - 1);
          if (previous) {
            previous.style.paddingBottom = "240px";
            result.grew = true;
          }
        }
        const pos = row && top(row);
        const visible =
          row &&
          row.getBoundingClientRect().height > 0 &&
          pos < view.clientHeight &&
          pos + row.getBoundingClientRect().height > 0;
        const live = view && view.scrollHeight - view.clientHeight - view.scrollTop <= 2;
        if (
          selected &&
          view &&
          !row &&
          rows().some((r) => /^[A-Z]+\d* message /.test(r.textContent) && !r.textContent.startsWith(id + " message "))
        )
          result.wrong++;
        if (selected && visible) {
          result.readable ??= time;
          if (!manual) result.maxBottomGap = Math.max(result.maxBottomGap ?? 0, view.scrollHeight - view.clientHeight - view.scrollTop);
        }
        if (selected && row && row.getBoundingClientRect().height > 0 && manual) {
          result.peak = Math.max(result.peak ?? 0, Math.abs(pos + 36));
          result.firstOffset ??= pos;
          result.offset = pos;
        }
        if (
          selected &&
          manual &&
          live &&
          view.scrollHeight > view.clientHeight &&
          rows().some((r) => r.textContent.includes(id + " message "))
        )
          result.bottom++;
        if (result.readable != null && !visible) result.missing++;
        if (result.readable != null && manual && row)
          result.readingDrift = Math.max(result.readingDrift ?? 0, Math.abs(pos + 36));
        if (selected && visible && (manual ? Math.abs(pos + 36) <= 4 : live)) {
          result.correct ??= time;
          result.sustained ??= time;
          end ??= now + windowMs;
        } else {
          delete result.sustained;
        }
        if ((end && now >= end) || (!end && result.selected != null && time > Math.max(1500, windowMs))) break;
      }
      result.pointer = result.sustained == null ? null : result.sustained + started - down;
      result.longTasks = longTasks.splice(0);
      result.writes = writes.length;
      result.storage = writes.reduce((a, b) => a + b, 0);
      result.mounts = mounts;
      return result;
    },
  };
}

export async function run(send, restrict, workingSet = () => null) {
  const dist = resolve(process.env.DIST ?? "apps/app/dist");
  const fixtures = await startFixtures({ dist });
  const log = (value) => console.log(JSON.stringify(value));
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const probe = (name, ...args) => evaluate("probe." + name + "(..." + JSON.stringify(args) + ")");
  const click = async (id) => {
    const point = await probe("aim", id);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", { ...point, type, button: "left", clickCount: 1 });
    }
  };
  const lengths = { M: 100, S: 20, L: 1000, H: 100, XL: 5000 };
  async function sample(id, manual = false, windowMs = 80, diagnostic) {
    const start = fixtures.stats.length;
    await probe("arm", id, manual ? 400 : (lengths[id] ?? 20), manual, windowMs, diagnostic);
    await click(id);
    const result = await probe("result");
    const requests = fixtures.stats.slice(start).filter((r) => r.url.includes("/ses_" + id + "/message"));
    return { ...result, reads: requests.length, bytes: requests.reduce((a, r) => a + (r.bytes ?? 0), 0) };
  }
  const memory = async (switches) => {
    await send("HeapProfiler.collectGarbage");
    const { metrics } = await send("Performance.getMetrics");
    const values = Object.fromEntries(metrics.map((m) => [m.name, m.value]));
    log({
      switches,
      heap: values.JSHeapUsedSize,
      dom: values.Nodes,
      listeners: values.JSEventListeners,
      cpu: values.TaskDuration,
      layout: values.LayoutDuration,
      script: values.ScriptDuration,
      workingSetKiB: workingSet(),
    });
  };
  try {
    restrict(fixtures.origin);
    await send("Page.enable");
    await send("Performance.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", { source: fixtures.seed + ";(" + observe.toString() + ")()" });
    await send("Page.navigate", { url: fixtures.origin + "/workspace/ws_bench/session/ses_M" });
    for (let i = 0; i < 100; i++) {
      await sleep(100);
      if (await evaluate("window.probe?.status().rows.some(r=>r.includes('M message 100'))")) break;
    }
    log({ status: await probe("status"), version: await evaluate("navigator.userAgent") });
    if (process.env.MODE === "inspect") return;
    const n = Number(process.env.N ?? 5);
    if (process.env.MODE === "cold") {
      for (let i = 1; i <= 15; i++) {
        const id = "C" + String(i).padStart(2, "0");
        for (let k = 0; k < 5; k++) {
          if (await evaluate('!!document.querySelector("[data-session-tab-id=ses_' + id + ']")')) break;
          await evaluate(
            'Array.from(document.querySelectorAll("span")).find(b=>/^Show .*more/.test(b.innerText))?.click()',
          );
          await sleep(80);
        }
        log({ scenario: "cold", i, ...(await sample(id)) });
      }
      if (process.env.EVICT) {
        await memory(0);
        for (let i = 1; i <= 100; i++) {
          const id = "C" + String(1 + ((i - 1) % 15)).padStart(2, "0");
          log({ scenario: "cycle", i, ...(await sample(id, false, 40)) });
          if ([20, 50, 100].includes(i)) await memory(i);
        }
      }
      return;
    }
    await memory(0);
    if (process.env.MODE !== "typing") {
      for (const scenario of ["short", "live", "manual"]) {
        const from = scenario === "short" ? "M" : "S";
        const to = scenario === "short" ? "S" : "L";
        const manual = scenario === "manual";
        if (manual) log({ position: await probe("position", "L", 400) });
        for (let i = 0; i <= n; i++) {
          if (manual && i && Math.abs((await probe("offset")) + 36) > 4)
            log({ reset: i, position: await probe("position", "L", 400) });
          if (i || scenario !== "short") await sample(from, false, 40);
          const result = await sample(to, manual);
          log({ scenario, i, ...result });
          if (scenario === "short" && [10, 25, 50].includes(i)) await memory(i * 2);
        }
      }
      await memory(6 * n);
      const repeat = Number(process.env.R ?? 1);
      for (let i = 1; i <= repeat; i++) {
        await probe("position", "L", 400);
        await sample("S");
        fixtures.append("L", 20);
        await sleep(2050);
        fixtures.delay("L", 2000);
        log({ scenario: "delayed", i, ...(await sample("L", true, 3200)) });
        fixtures.delay("L", 0);
      }
      for (const diagnostic of ["positive", "growth"]) {
        await probe("position", "L", 400);
        await sample("S");
        const value = await sample("L", true, 1350, diagnostic);
        log({ scenario: diagnostic, i: 1, ...value });
        if (diagnostic === "positive" && !(value.peak > 40 && Math.abs(value.offset + 36) <= 4))
          throw Error("Missed the one-frame positive control");
      }
      await probe("position", "L", 400);
      await click("S");
      await click("M");
      log({ scenario: "rapid", i: 1, ...(await sample("L", true, 1100)) });
    }
    await sample("S");
    const stream = fixtures.stream(["C01", "C02", "C03"], 2500);
    await sleep(150);
    for (let i = 1; i <= 20; i++) {
      await probe("draft");
      await send("Input.dispatchKeyEvent", { type: "char", text: "x", key: "x", code: "KeyX" });
      const typed = await evaluate("window.typed");
      log({ scenario: "draft", i, ...typed });
      if (typed.error) break;
      await sleep(60);
    }
    log({ stream: await stream });
    await sample("M");
    await sample("S");
    log({
      draftRestored: await evaluate(
        'document.querySelector("[contenteditable=true]").textContent.includes("x".repeat(20))',
      ),
    });
  } catch (e) {
    log({ requests: fixtures.stats.slice(-8), failure: await probe("status").catch(() => null) });
    throw e;
  } finally {
    await fixtures.close();
  }
}
