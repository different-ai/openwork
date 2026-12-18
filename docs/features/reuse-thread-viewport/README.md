# Show recent conversations during refresh

`reuseThreadViewport` · cloud and self-hosted · off by default · reachjalil

When you return to a conversation, OpenWork can show the latest page from memory while it refreshes. The preview is limited to five recent conversations and expires after 15 seconds. It adds no saved messages to disk. Sending still reads current history.

## Verification

Switch between two long conversations. Wait three seconds before returning to the first. Check the bottom and a saved reading position in the latest page. Both should be visible before a delayed history response arrives. Check that the response shows new messages and that changing accounts prevents reuse.

Watch the time to the first visible message, scroll position and history errors. Turn the flag off to wait for the usual refresh when returning to the latest page.
