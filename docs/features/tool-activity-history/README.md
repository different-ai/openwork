# Searchable tool activity

- **Deployment:** OpenWork Cloud
- **Owner:** [benjaminshafii](https://github.com/benjaminshafii)

Sign in as a workspace member, and open **Home → See all your usage → Tool activity**. Search recent recorded tool runs by tool name, status, or run reference. **Copy reference** copies only the run ID, which can be pasted back into search or shared with support.

![My Usage filtered to a failed Gmail run, with Copy reference available](./tool-activity-history.png)

The view covers the past 30 days of existing Code Mode and Workflow receipts attributed to the current member in the active workspace, not every tool call on the desktop. A row shows tool names, run outcome, finish time, and duration. **Completed** and **Failed** describe the recorded run, not individual calls within it. The endpoint never selects tool inputs, results, code, or raw error messages, and never returns receipts from other members.

The paginated read uses existing receipts. Watch latency and error rates for `GET /v1/tool-activity/me`.
