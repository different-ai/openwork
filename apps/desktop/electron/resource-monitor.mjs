const INTERVAL = 30_000;
const countBucket = (count) => count > 0 ? 2 ** Math.floor(Math.log2(count)) : 0;

// Electron already divides CPU by logical processor count. Working sets are
// reported in KiB and can include pages shared between several processes.
function sample(metrics, tabs) {
  let cpu = 0, rendererCpu = 0, renderers = 0, kib = 0;
  for (const metric of metrics) {
    cpu += metric.cpu.percentCPUUsage;
    kib += metric.memory?.workingSetSize ?? 0;
    if (metric.type === "Tab") {
      renderers++;
      rendererCpu += metric.cpu.percentCPUUsage;
    }
  }
  return {
    cpu, kib,
    fields: {
      cpu_pct: Math.floor(cpu / 10) * 10,
      renderer_cpu_pct: Math.floor(rendererCpu / 10) * 10,
      working_set_mib: kib ? Math.floor(kib / 1024 / 256) * 256 : null,
      renderers: countBucket(renderers),
      browser_tabs: countBucket(tabs),
    },
  };
}

export function createResourceMonitor({ version, totalBytes, read, tabCount, summary, warn }) {
  let installation = null, timer;
  function configure(id) {
    if (installation === id) return;
    clearInterval(timer);
    installation = id;
    if (!id) return;

    let previous = null, samples = 0, peaks = {};
    const cpu = { streak: 0, next: 0 };
    const memory = { streak: 0, next: 0 };
    function check(kind, state, high, required, now, fields) {
      state.streak = high ? state.streak + 1 : 0;
      if (state.streak < required || now < state.next) return;
      state.next = now + 3_600_000;
      warn(kind, ["desktop-resource-pressure", version, kind], fields);
    }

    timer = setInterval(() => {
      try {
        const now = Date.now();
        const metrics = read();
        // Prime Electron's CPU counters at startup and after missed intervals.
        const elapsed = previous === null ? 0 : now - previous;
        previous = now;
        if (elapsed <= 0 || elapsed > 2 * INTERVAL || !metrics.length) {
          cpu.streak = memory.streak = 0;
          return;
        }
        const current = sample(metrics, tabCount());
        for (const [key, value] of Object.entries(current.fields)) {
          const name = "peak_" + key;
          if (value !== null) peaks[name] = Math.max(peaks[name] ?? 0, value);
        }
        check("cpu", cpu, current.cpu >= 50, 6, now, current.fields);
        check("memory", memory, totalBytes > 0 && current.kib * 1024 >= totalBytes * 0.4, 10, now, current.fields);
        if (++samples === 30) {
          const completed = peaks;
          peaks = {};
          samples = 0;
          summary(completed);
        }
      } catch {
        // A failed native read must neither stop the desktop nor bridge a gap.
        previous = null;
      }
    }, INTERVAL);
    timer.unref?.();
  }
  return { configure };
}
