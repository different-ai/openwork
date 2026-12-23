# Throttle idle browser tabs

The desktop flag `idleBrowserThrottling` is off by default for cloud and self-hosted deployments. Owner @reachjalil.

When enabled, Chromium can slow timers and stop animation frames in a hidden built-in browser tab after 15 seconds of inactivity. OpenWork removes that page from the hidden window where active agents take screenshots. The document stays in memory, including form input. Showing the tab or resuming browser work wakes it without a reload. Browser operations, page loads, downloads and playing media keep the page awake.

## Try it

Enable the flag for a test member. Open two conversations with animated pages, leave one hidden and wait 15 seconds. Compare animation activity and renderer CPU with the flag off and on. Ask the hidden conversation to take a screenshot and check that the page and its form values survive. The Electron browser concurrency test exercises this with a shorter idle delay.

Watch for stalled screenshots, delayed page updates or interrupted actions. Turning the flag off cancels pending timers and wakes existing pages. It leaves the current tabs and tasks in place.
