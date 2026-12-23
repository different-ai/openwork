# Advance single-choice questions

With `questionAutoAdvance` enabled, activating a single choice in a multi-question chat moves to the next step. Back restores earlier answers and preserves later selections. Arrow keys move between radio options without advancing. Typed answers and checkboxes still use Next. The last step always requires Send.

Disable the flag to require Next on every intermediate step. Connection decisions use their own card and are independent of this flag.

## Desktop component examples

The same two-question prompt with [manual progression](q-before.png) and [automatic progression after revising the first choice](q-after.png). The [narrow reconnect card](branch-narrow.png) shows the separate sign-in decision at a 337 px viewport. All three examples use simulated data.
