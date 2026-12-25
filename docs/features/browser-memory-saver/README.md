# Browser memory saver

The desktop flag `browserMemorySaver` is off by default for cloud and self-hosted deployments. Owner @reachjalil. It works independently of `idleBrowserThrottling`.

After a task ends, a hidden reference page can release its native web contents after ten idle minutes. The tab stays in its conversation. Showing the tab or reading it again loads the saved URL into a fresh document. Content can change, a connection is required, and in-memory page state is lost.

Only direct, successful HTML lookups opened by a task qualify. Personal tabs, explicit keep tabs, handoffs, pages with input, history, media or frames, and pages in active use stay loaded. These checks cannot detect all application state. The page can veto closing.

## Try it

Enable the flag for a test member. Have a task open a static article, finish the turn, hide the panel and wait ten minutes. Check that the tab is listed as suspended and its native page is gone. Return to the tab and check that the same tab reloads once. Repeat with a form and verify it stays live. The Electron browser concurrency fixture uses a shorter delay.

Watch for unexpected reloads, lost state or delayed reads. Turning off the flag cancels pending timers. Previously suspended pages still reload on demand.
