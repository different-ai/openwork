# Faster artifact opens

- Flag: `artifactFastOpen` (Cloud, off by default)
- Owner: @benjaminshafii

Open a published artifact from the Artifacts page. The host can fetch the known revision's view while it checks the live tool listing, instead of waiting for the two requests in sequence. It only displays the revision advertised by the live tool, and still checks member access and workspace policy. If the artifact was republished, the host loads the newly advertised revision. There is no change to saved rows or tool approval.

Compare `openwork.mcp-app.dashboard.discovery-resolve` with the flag on and off. Watch for resource or launch failures after publishing an update. Turning the flag off returns new connections to sequential loading; older hosts and self-hosted installs keep their existing behavior.

## Before and after

In a Mac Studio run of the real Artifacts page with 175 ms added to each artifact MCP request, cold resolve went from 762 ms to 586 ms and click to first paint went from 1,200 ms to 1,020 ms (one cold sample per flag setting). The backend trace showed the listing and resource read arriving 184 ms apart before, and in the same millisecond after. Reloading with a cached view and reopening without a reload showed no measurable speedup. These are local, latency-injected results, not production timings.
