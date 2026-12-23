export function trackWindowInView({ window, powerMonitor, publish, alwaysInView = false }) {
  const outOfView = { hidden: false, minimized: false, screenLocked: false };
  let inView = true;

  const note = (change) => {
    Object.assign(outOfView, change);
    const next = alwaysInView || !Object.values(outOfView).some(Boolean);
    if (next === inView) return;
    inView = next;
    publish(inView);
  };

  const windowHandlers = {
    hide: () => note({ hidden: true }),
    show: () => note({ hidden: false }),
    minimize: () => note({ minimized: true }),
    restore: () => note({ minimized: false }),
    focus: () => note({ hidden: false, minimized: false, screenLocked: false }),
  };
  const powerHandlers = {
    "lock-screen": () => note({ screenLocked: true }),
    "unlock-screen": () => note({ screenLocked: false }),
  };

  for (const [name, handler] of Object.entries(windowHandlers)) window.on(name, handler);
  for (const [name, handler] of Object.entries(powerHandlers)) powerMonitor.on(name, handler);

  return {
    inView: () => inView,
    dispose() {
      for (const [name, handler] of Object.entries(powerHandlers)) powerMonitor.removeListener(name, handler);
    },
  };
}
