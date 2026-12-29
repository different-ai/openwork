# Preload recent chats

The desktop flag `preloadRecentChats` is off by default for cloud and self-hosted deployments. Owner @benjaminshafii.

When enabled, the app reads the latest 24 messages of up to 100 recent top-level chats while it is idle, one at a time, and highlights the code in their last replies. Opening one of those chats shows it from memory and then checks for newer messages. Archived chats and subagent chats are skipped. Preloading stops once it has read about 96 MB, and checks for changed chats every 15 minutes.

Without the flag, the first open of a chat reads its messages after the click. Returning to a chat opened in the last 30 minutes is fast either way.

## Try it

Enable the flag for a test member and restart the app. Wait about a minute, then open several recent chats from the sidebar. They should appear without a loading placeholder. Send a message to one from another window and reopen it: the new message should appear after the background check.

## What to watch

Preloading adds memory use at startup: about 117 MB in a history of 10,000 chats with large tool results. Watch renderer memory, and history requests to the local server after launch.

Turning the flag off stops preloading and cancels the read in progress. Chats already in memory stay usable, and no stored data changes.
