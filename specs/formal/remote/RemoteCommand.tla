---------------------------- MODULE RemoteCommand ----------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Runners, MaxClaims, MaxCompletions, RejectExactRetry

NoRunner == "none"
NoPayload == "none"
Payloads == {"delivered-a", "delivered-b", "failed"}
Terminal == {"delivered", "failed"}
StatusOf(p) == IF p = "failed" THEN "failed" ELSE "delivered"

ClaimRequest == [pending : BOOLEAN, allowed : BOOLEAN, recover : BOOLEAN]
NoRequest == [pending |-> FALSE, allowed |-> FALSE, recover |-> FALSE]

VARIABLES status, runner, payload, deadlinePassed, claimAttempts, requests,
          completionAttempts, successfulClaimers, completionWrites, reply, replayExpected
vars == <<status, runner, payload, deadlinePassed, claimAttempts, requests,
          completionAttempts, successfulClaimers, completionWrites, reply, replayExpected>>

\* ee/apps/den-api/src/remote-sessions/commands.ts: databaseRemoteSessionCommandStore.enqueue,
\* after the insert commits. Admission retry/key handling precedes this model.
Init ==
    /\ status = "pending"
    /\ runner = NoRunner
    /\ payload = NoPayload
    /\ deadlinePassed = FALSE
    /\ claimAttempts = 0
    /\ requests = [r \in Runners |-> NoRequest]
    /\ completionAttempts = 0
    /\ successfulClaimers = {}
    /\ completionWrites = 0
    /\ reply = "none"
    /\ replayExpected = "none"

\* ee/apps/den-api/src/routes/session-runners/index.ts: claim's Date.now() reaches
\* expiresAt. Time advances independently of whether anybody persists expiration.
PassDeadline ==
    /\ ~deadlinePassed
    /\ deadlinePassed' = TRUE
    /\ UNCHANGED <<status, runner, payload, claimAttempts, requests, completionAttempts,
                   successfulClaimers, completionWrites, reply, replayExpected>>

\* ee/apps/den-api/src/remote-sessions/commands.ts: databaseRemoteSessionCommandStore.get,
\* conditional UPDATE. Its earlier read may be stale; the UPDATE cannot expire a terminal row.
RecordExpiry ==
    /\ deadlinePassed
    /\ status \in {"pending", "claimed"}
    /\ status' = "expired"
    /\ UNCHANGED <<runner, payload, deadlinePassed, claimAttempts, requests, completionAttempts,
                   successfulClaimers, completionWrites, reply, replayExpected>>

\* ee/apps/den-api/src/routes/session-runners/index.ts: capture `claim.now`
\* before calling the store; a wait for the row lock does not refresh it.
BeginClaim(r, recover) ==
    /\ requests[r] = NoRequest
    /\ claimAttempts < MaxClaims
    /\ claimAttempts' = claimAttempts + 1
    /\ requests' = [requests EXCEPT ![r] = [pending |-> TRUE, allowed |-> ~deadlinePassed, recover |-> recover]]
    /\ UNCHANGED <<status, runner, payload, deadlinePassed, completionAttempts,
                   successfulClaimers, completionWrites, reply, replayExpected>>

\* ee/apps/den-api/src/remote-sessions/commands.ts: databaseRemoteSessionCommandStore.claim
\* and remoteSessionCommandRecoverable. The SELECT FOR UPDATE and write serialize per row.
Claim(r) ==
    /\ requests[r] # NoRequest
    /\ LET take == requests[r].allowed /\ status = "pending"
           replay == requests[r].allowed /\ status = "claimed" /\ runner = r /\ requests[r].recover
           ok == take \/ replay
       IN /\ requests' = [requests EXCEPT ![r] = NoRequest]
          /\ status' = IF take THEN "claimed" ELSE status
          /\ runner' = IF take THEN r ELSE runner
          /\ successfulClaimers' = IF ok THEN successfulClaimers \cup {r} ELSE successfulClaimers
          /\ reply' = IF ok THEN "ok" ELSE "conflict"
          /\ replayExpected' = "none"
          /\ UNCHANGED <<payload, deadlinePassed, completionAttempts, completionWrites, claimAttempts>>

\* ee/apps/den-api/src/remote-sessions/commands.ts: databaseRemoteSessionCommandStore.complete
\* and remoteSessionCommandCompletionMatches. The original claimant may finish late;
\* retrying the exact terminal outcome returns the old row without a write.
Complete(p) ==
    LET first == status \in {"claimed", "expired"}
        exact == p = payload
        ok == first \/ (exact /\ ~RejectExactRetry)
    IN /\ runner \in Runners
       /\ completionAttempts < MaxCompletions
       /\ completionAttempts' = completionAttempts + 1
       /\ status' = IF first THEN StatusOf(p) ELSE status
       /\ payload' = IF first THEN p ELSE payload
       /\ completionWrites' = IF first THEN completionWrites + 1 ELSE completionWrites
       /\ reply' = IF ok THEN "ok" ELSE "conflict"
       /\ replayExpected' = IF first THEN "none" ELSE IF exact THEN "ok" ELSE "conflict"
       /\ UNCHANGED <<runner, deadlinePassed, claimAttempts, requests, successfulClaimers>>

Next == PassDeadline \/ RecordExpiry
     \/ (\E r \in Runners, recover \in BOOLEAN: BeginClaim(r, recover))
     \/ (\E r \in Runners: Claim(r))
     \/ (\E p \in Payloads: Complete(p))
Spec == Init /\ [][Next]_vars

ASSUME NoRunner \notin Runners /\ Runners # {}
    /\ MaxClaims \in Nat /\ MaxCompletions \in Nat /\ RejectExactRetry \in BOOLEAN

TypeOK ==
    /\ status \in {"pending", "claimed", "expired"} \cup Terminal
    /\ runner \in Runners \cup {NoRunner}
    /\ payload \in Payloads \cup {NoPayload}
    /\ deadlinePassed \in BOOLEAN
    /\ claimAttempts \in 0..MaxClaims
    /\ requests \in [Runners -> ClaimRequest]
    /\ completionAttempts \in 0..MaxCompletions
    /\ successfulClaimers \in SUBSET Runners
    /\ completionWrites \in 0..MaxCompletions
    /\ reply \in {"none", "ok", "conflict"}
    /\ replayExpected \in {"none", "ok", "conflict"}

OneClaimant == successfulClaimers = (IF runner = NoRunner THEN {} ELSE {runner})
SingleSettlement ==
    /\ IF status \in Terminal
       THEN runner \in Runners /\ payload \in Payloads /\ status = StatusOf(payload) /\ completionWrites = 1
       ELSE payload = NoPayload /\ completionWrites = 0
    /\ status = "expired" => deadlinePassed
ExactRetryReply == replayExpected # "none" => reply = replayExpected
=============================================================================
