# Browser memory saver

The desktop browser automatically unloads eligible reference pages after a task ends and the page has been hidden and idle for ten minutes. The tab stays in its conversation. Showing the tab or reading it again loads the saved URL into a fresh document. Content can change, a connection is required, and in-memory page state is lost.

Only direct, successful HTML lookups opened by a task qualify. Personal tabs, explicit keep tabs, handoffs, pages with input, history, media or frames, and pages in active use stay loaded. These checks cannot detect all application state. The page can veto closing.

## Verification

Have a task open a static article, finish the turn, hide the panel and wait ten minutes. Check that the tab is listed as suspended and its native page is gone. Return to the tab and check that the same tab reloads once. Repeat with a form and verify it stays live. The Electron browser concurrency fixture uses a shorter delay.
