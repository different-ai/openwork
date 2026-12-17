# Searchable tool activity

- **Feature key:** `toolActivityHistory`
- **Deployment:** Cloud, off by default
- **Owner:** [benjaminshafii](https://github.com/benjaminshafii)

Enable the feature for a test organization or member, sign in as that member, and open **Home → See all your usage → Tool activity**. Search recent recorded tool runs by tool name, status, or run reference. **Copy reference** copies only the run ID, which can be pasted back into search or shared with support.

![My Usage filtered to a failed Gmail run, with Copy reference available](./tool-activity-history.png)

The view covers the past 30 days of existing Code Mode and Workflow receipts attributed to the current member in the active workspace, not every tool call on the desktop. A row shows tool names, run outcome, finish time, and duration. **Completed** and **Failed** describe the recorded run, not individual calls within it. The endpoint never selects tool inputs, results, code, or raw error messages, and never returns receipts from other members.

Turning the flag off hides the section once workspace state refreshes and immediately blocks new reads with `feature_disabled`. It does not change how receipts are recorded or affect the existing Workflow Runs surface.

Watch request latency and the error rate for `GET /v1/tool-activity/me` during a pilot. The read is paginated; there is no extra receipt storage or migration.
