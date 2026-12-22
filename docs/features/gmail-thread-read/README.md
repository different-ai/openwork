# Read Gmail threads

`gmailThreadRead` is generally available on OpenWork Cloud, with no rollout setting to enable. It is on by default on self-hosted deployments, and explicit `false` settings still turn it off there. Owner: `yomgui`.

Connect Google Workspace with Gmail read access. Search for "Gmail thread" and pass a thread ID from a Gmail message. The result lists message headers, snippets, and label IDs in Gmail timestamp order without downloading message bodies.

On self-hosted deployments, turning it off hides the thread-read tool and blocks new thread-read requests. Message search and single-message reads continue to work. No mailbox state is changed and no extra OAuth scope is required. When troubleshooting, check for connection errors (409) and Google upstream errors (502).
