# Browser tool approvals

`browserToolApprovals` · OpenWork Cloud only · off by default · owner: [benjaminshafii](https://github.com/benjaminshafii)

A connected third-party MCP client that hits an **Ask** rule can give the person a link to review the pending request in a browser. Opening the link never approves anything. The person signs in to the account that made the request and chooses **Deny** or **Allow once**. The page shows the tool, connection, workspace, and request time, but no tool arguments or results.

**Allow once** uses the existing approval scope: the next eligible chat use of the named tool on the same connection by the same member. It is not bound to the exact inputs or to the requesting client. OpenWork does not automatically resume the external call; the person can return to that app and explicitly ask it to try again. The request is not a change to connector access or workspace rules. Desktop, Personal Agents, and Automations keep their existing approval paths and retry behavior.

The gateway and connector proxy include the review URL in `approvalUrl` and in the error message. Interactive Code Mode includes the URL in its tool error text. Opening or refreshing the review URL never saves a decision.

![Signed-in review shows the tool and connection with Deny and Allow once actions.](review.png)

## Rollout

1. In a test workspace, set a connector tool's permission to **Ask**. Connect a third-party MCP client with write scope and run the tool with the flag off: the refusal directs the person to Desktop and has no browser review link.
2. Enable `browserToolApprovals` for the test member or workspace. Repeat from the third-party client. Open the link signed out, sign in, and check that the workspace, connection, and tool are correct. Before deciding, verify the provider did not receive the call. Try the link as another member and verify they cannot decide.
3. Deny the request and verify no permission was granted. On a fresh request, choose **Allow once**, return to the client and explicitly ask it to try again. The next eligible attempt can consume the approval; another attempt needs a new approval.
4. Watch feature usage and `needs_approval` refusals. Missing, expired, inaccessible, and already-decided requests show an unavailable state. Turning the flag off removes links from new refusals and locks browser review; existing requests and decisions are kept, and the existing Desktop and member approval paths remain available.
