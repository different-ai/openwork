# Browser tool approvals

OpenWork Cloud only · owner: [benjaminshafii](https://github.com/benjaminshafii)

A connected third-party MCP client that hits an **Ask** rule can give the person a link to review the pending request in a browser. Opening the link never approves anything. The person signs in to the account that made the request and chooses **Deny** or **Allow once**. The page shows the tool, connection, workspace, and request time, but no tool arguments or results.

**Allow once** uses the existing approval scope: the next eligible chat use of the named tool on the same connection by the same member. It is not bound to the exact inputs or to the requesting client. OpenWork does not automatically resume the external call; the person can return to that app and explicitly ask it to try again. The request is not a change to connector access or workspace rules. Desktop, Personal Agents, and Automations keep their existing approval paths and retry behavior.

The gateway and connector proxy include the review URL in `approvalUrl` and in the error message. Interactive Code Mode includes the URL in its tool error text. Opening or refreshing the review URL never saves a decision.

![Signed-in review shows the tool and connection with Deny and Allow once actions.](review.png)

## Verification

1. In a test workspace, set a connector tool's permission to **Ask**. Connect a third-party MCP client with write scope and run the tool.
2. Open the link signed out, sign in, and check that the workspace, connection, and tool are correct. Before deciding, verify the provider did not receive the call. Try the link as another member and verify they cannot decide.
3. Deny the request and verify no permission was granted. On a fresh request, choose **Allow once**, return to the client and explicitly ask it to try again. The next eligible attempt can consume the approval; another attempt needs a new approval.
4. Check that missing, expired, inaccessible, and already-decided requests show an unavailable state.
