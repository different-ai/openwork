-------------------------- MODULE McpDiscoveryStream --------------------------
EXTENDS Naturals, Sequences

CONSTANTS MaxChecks, AbortWriterOnRequest
VARIABLES phase, checks, pending, active, writes, requestAborted, streamAborted, closed

vars == <<phase, checks, pending, active, writes, requestAborted, streamAborted, closed>>
Result == MaxChecks + 1
Error == MaxChecks + 2
Terminal == {Result, Error}
Events == 1..Error
EventSeq(s) == /\ DOMAIN s = 1..Len(s)
               /\ Len(s) <= MaxChecks + 1
               /\ \A i \in DOMAIN s: s[i] \in Events

TypeOK ==
  /\ phase \in {"beforeDiscover", "discovering", "draining", "finished"}
  /\ checks \in 0..MaxChecks
  /\ EventSeq(pending)
  /\ active \in 0..Error
  /\ EventSeq(writes)
  /\ requestAborted \in BOOLEAN
  /\ streamAborted \in BOOLEAN
  /\ closed \in BOOLEAN

Init ==
  /\ phase = "beforeDiscover"
  /\ checks = 0
  /\ pending = <<>>
  /\ active = 0
  /\ writes = <<>>
  /\ requestAborted = FALSE
  /\ streamAborted = FALSE
  /\ closed = FALSE

\* ee/apps/den-api/src/routes/org/mcp-discovery-stream.ts, streamMcpDiscovery:
\* invoke the discover callback, unless already closed by an abort.
Discover ==
  /\ phase = "beforeDiscover"
  /\ phase' = IF closed THEN "draining" ELSE "discovering"
  /\ UNCHANGED <<checks, pending, active, writes, requestAborted, streamAborted, closed>>

\* mcp-discovery-stream.ts, streamMcpDiscovery onCheck -> enqueue("check", ...).
\* packages/mcp-enterprise-client/src/requirements-discovery.ts, emit suppresses
\* checks after the discovery signal is aborted.
EnqueueCheck ==
  /\ phase = "discovering"
  /\ ~closed
  /\ checks < MaxChecks
  /\ checks' = checks + 1
  /\ pending' = Append(pending, checks')
  /\ UNCHANGED <<phase, active, writes, requestAborted, streamAborted, closed>>

\* mcp-discovery-stream.ts, streamMcpDiscovery queues result on return, error on throw.
EnqueueTerminal(event) ==
  /\ phase = "discovering"
  /\ phase' = "draining"
  /\ pending' = Append(pending, event)
  /\ UNCHANGED <<checks, active, writes, requestAborted, streamAborted, closed>>

\* mcp-discovery-stream.ts, enqueue promise continuation calls writeSSE only if
\* open; it otherwise drains the skipped entry. Invocation is not completion.
WriteSSE ==
  /\ active = 0
  /\ Len(pending) > 0
  /\ pending' = Tail(pending)
  /\ active' = IF closed THEN 0 ELSE Head(pending)
  /\ writes' = IF closed THEN writes ELSE Append(writes, Head(pending))
  /\ UNCHANGED <<phase, checks, requestAborted, streamAborted, closed>>

\* Hono StreamingApi.write: writer.write settles when downstream accepts.
\* Downstream is not assumed to read eventually.
WriteAccepted ==
  /\ active # 0
  /\ ~streamAborted
  /\ active' = 0
  /\ UNCHANGED <<phase, checks, pending, writes, requestAborted, streamAborted, closed>>

\* Hono StreamingApi.abort cancels its reader, settling a backpressured write
\* even without downstream reads. Model this separate asynchronous continuation.
WriteReleasedByAbort ==
  /\ active # 0
  /\ streamAborted
  /\ active' = 0
  /\ UNCHANGED <<phase, checks, pending, writes, requestAborted, streamAborted, closed>>

\* mcp-discovery-stream.ts, streamMcpDiscovery request abort listener (also the
\* pre-aborted check): close discovery, and with the flag, call stream.abort().
OnRequestAbort ==
  /\ phase # "finished"
  /\ ~requestAborted
  /\ requestAborted' = TRUE
  /\ closed' = TRUE
  /\ streamAborted' = (streamAborted \/ AbortWriterOnRequest)
  /\ UNCHANGED <<phase, checks, pending, active, writes>>

\* mcp-discovery-stream.ts, stream.onAbort(close); Hono aborts the writer when
\* the response is cancelled independently of the incoming request signal.
OnStreamAbort ==
  /\ phase # "finished"
  /\ ~streamAborted
  /\ streamAborted' = TRUE
  /\ closed' = TRUE
  /\ UNCHANGED <<phase, checks, pending, active, writes, requestAborted>>

\* mcp-discovery-stream.ts, streamMcpDiscovery finally awaits pending, calls
\* close, removes the request abort listener, and returns.
Finish ==
  /\ phase = "draining"
  /\ pending = <<>>
  /\ active = 0
  /\ phase' = "finished"
  /\ closed' = TRUE
  /\ UNCHANGED <<checks, pending, active, writes, requestAborted, streamAborted>>

Next == Discover \/ EnqueueCheck \/ (\E event \in Terminal: EnqueueTerminal(event))
        \/ WriteSSE \/ WriteAccepted \/ WriteReleasedByAbort \/ OnRequestAbort \/ OnStreamAbort \/ Finish

Spec == Init /\ [][Next]_vars
        /\ WF_vars(Discover) /\ WF_vars(EnqueueTerminal(Result) \/ EnqueueTerminal(Error))
        /\ WF_vars(WriteSSE) /\ WF_vars(WriteReleasedByAbort) /\ WF_vars(Finish)

OrderedWrites ==
  \A i \in 1..Len(writes):
    IF writes[i] \in Terminal THEN i = Len(writes) ELSE writes[i] = i

RequestAbortFinishes == requestAborted ~> (phase = "finished")
=============================================================================
