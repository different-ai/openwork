# Throttle idle browser tabs

After 15 seconds of inactivity, the desktop browser lets Chromium slow timers and stop animation frames in a hidden tab. OpenWork removes that page from the hidden window where active tasks take screenshots. Showing the tab or resuming browser work wakes it. Browser operations, page loads, downloads and playing media keep the page awake.

Throttling preserves the document and form input. After ten idle minutes, [Memory Saver](../browser-memory-saver/README.md) can unload eligible reference pages.

## Verification

Open two conversations with animated pages, leave one hidden and wait 15 seconds. Check that background animations slow down. Ask the hidden conversation to take a screenshot and verify that the page and its form values survive. The Electron browser concurrency test exercises this with a shorter idle delay.
