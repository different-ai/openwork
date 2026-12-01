---------------------------- MODULE Automations ----------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Occurrences, MaxAttempts, AtomicCancellation
VARIABLES status, attempt, cancelRequested, cancelSnapshot, terminal

Active == {"queued", "running"}
Terminal == {"succeeded", "failed", "cancelled", "skipped"}
Statuses == Active \cup Terminal \cup {"missing"}
vars == <<status, attempt, cancelRequested, cancelSnapshot, terminal>>

Init ==
  /\ status = [o \in Occurrences |-> "missing"]
  /\ attempt = [o \in Occurrences |-> 0]
  /\ cancelRequested = [o \in Occurrences |-> FALSE]
  /\ cancelSnapshot = [o \in Occurrences |-> "missing"]
  /\ terminal = [o \in Occurrences |-> "missing"]

TypeOK ==
  /\ status \in [Occurrences -> Statuses]
  /\ attempt \in [Occurrences -> 0..MaxAttempts]
  /\ cancelRequested \in [Occurrences -> BOOLEAN]
  /\ cancelSnapshot \in [Occurrences -> Statuses]
  /\ terminal \in [Occurrences -> Terminal \cup {"missing"}]

Remember(o, result) ==
  terminal' = IF result \in Terminal /\ terminal[o] = "missing"
              THEN [terminal EXCEPT ![o] = result] ELSE terminal

\* service.ts tick/claimAndDispatch supply a due occurrence; repository.ts claim
\* serializes the idempotency check and skips ordinary overlapping runs.
claim(o) ==
  /\ status[o] = "missing"
  /\ LET result == IF \E other \in Occurrences : status[other] \in Active
                   THEN "skipped" ELSE "queued"
     IN /\ status' = [status EXCEPT ![o] = result]
        /\ Remember(o, result)
  /\ UNCHANGED <<attempt, cancelRequested, cancelSnapshot>>

\* repository.ts claimDesktop (claimCloudOnce has the same queued-to-running write).
claimDesktop(o) ==
  /\ status[o] = "queued"
  /\ attempt[o] < MaxAttempts
  /\ status' = [status EXCEPT ![o] = "running"]
  /\ attempt' = [attempt EXCEPT ![o] = @ + 1]
  /\ UNCHANGED <<cancelRequested, cancelSnapshot, terminal>>

\* repository.ts complete: successful writes require the current running attempt
\* and a valid lease; the timing of lease validity is abstracted by action choice.
complete(o, a, result) ==
  /\ status[o] = "running"
  /\ attempt[o] = a
  /\ status' = [status EXCEPT ![o] = result]
  /\ Remember(o, result)
  /\ UNCHANGED <<attempt, cancelRequested, cancelSnapshot>>

\* repository.ts recoverExpiredLeases: abstract a successful expiry update.
recoverExpiredLeases(o) ==
  /\ status[o] = "running"
  /\ LET result == IF attempt[o] < MaxAttempts THEN "queued" ELSE "failed"
     IN /\ status' = [status EXCEPT ![o] = result]
        /\ Remember(o, result)
  /\ UNCHANGED <<attempt, cancelRequested, cancelSnapshot>>

\* repository.ts expireUnclaimedDesktop: abstract a successful deadline-guarded update.
expireUnclaimedDesktop(o) ==
  /\ status[o] = "queued"
  /\ LET result == IF attempt[o] = 0 THEN "skipped" ELSE "failed"
     IN /\ status' = [status EXCEPT ![o] = result]
        /\ Remember(o, result)
  /\ UNCHANGED <<attempt, cancelRequested, cancelSnapshot>>

\* repository.ts requestCancellation: initial ownership SELECT. Its status
\* snapshot can be stale at the subsequent UPDATE.
requestCancellationRead(o) ==
  /\ status[o] # "missing"
  /\ cancelSnapshot[o] = "missing"
  /\ cancelSnapshot' = [cancelSnapshot EXCEPT ![o] = status[o]]
  /\ UNCHANGED <<status, attempt, cancelRequested, terminal>>

\* repository.ts requestCancellation: flagged UPDATE evaluates the current row;
\* the legacy implementation writes status copied from the ownership SELECT.
requestCancellation(o) ==
  /\ cancelSnapshot[o] # "missing"
  /\ LET source == IF AtomicCancellation THEN status[o] ELSE cancelSnapshot[o]
         result == IF source = "queued" THEN "cancelled" ELSE source
     IN /\ status' = [status EXCEPT ![o] = result]
        /\ cancelRequested' = [cancelRequested EXCEPT ![o] = @ \/ (~AtomicCancellation) \/ source \in Active]
        /\ Remember(o, result)
  /\ cancelSnapshot' = [cancelSnapshot EXCEPT ![o] = "missing"]
  /\ UNCHANGED attempt

Next == \E o \in Occurrences :
  \/ claim(o)
  \/ claimDesktop(o)
  \/ \E a \in 1..MaxAttempts, result \in {"succeeded", "failed", "cancelled"} : complete(o, a, result)
  \/ recoverExpiredLeases(o)
  \/ expireUnclaimedDesktop(o)
  \/ requestCancellationRead(o)
  \/ requestCancellation(o)

Spec == Init /\ [][Next]_vars

TerminalIsFinal == \A o \in Occurrences : terminal[o] # "missing" => status[o] = terminal[o]
NoOverlappingRuns == Cardinality({o \in Occurrences : status[o] \in Active}) <= 1
=============================================================================
