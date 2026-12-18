# Preload conversations on intent

`desktopIntentPrefetch` · cloud and self-hosted · off by default · reachjalil

The desktop sidebar starts one read for the opening page after 65 ms of mouse hover or keyboard focus, or immediately on a primary mouse press. Only conversations in the connected workspace qualify. Opening the conversation reuses the read. Leaving the row, scrolling, dragging or selecting several conversations cancels unused work.

## Verification

Enable the flag and open a workspace with several conversations. In the network inspector, watch the history requests while hovering briefly, tabbing through rows and opening a conversation. Confirm the clicked row reuses the opening request and that scrolling the list does not issue a sequence of reads. Watch request count, cancellations and time to the first visible message.

Turn the flag off to restore the 250 ms hover and focus delay and disable preloading on press.
