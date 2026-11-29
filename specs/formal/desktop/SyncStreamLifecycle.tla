-------------------------- MODULE SyncStreamLifecycle -------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS MaxAttempts, FenceRetiredCatch
ASSUME MaxAttempts \in Nat \ {0} /\ FenceRetiredCatch \in BOOLEAN

Attempts == 1..MaxAttempts
NoController == 0
Phases == {"connecting", "live", "reconnecting", "stale", "auth-blocked"}
Stages == {"unused", "subscribing", "reading", "finished"}

VARIABLES lastAttempt, activeConnectionController, stage, aborted, retryTimer,
          disposed, phase

vars == <<lastAttempt, activeConnectionController, stage, aborted, retryTimer,
          disposed, phase>>

InFlight == {a \in Attempts : stage[a] \in {"subscribing", "reading"}}

TypeOK ==
  /\ lastAttempt \in 0..MaxAttempts
  /\ activeConnectionController \in {NoController} \cup Attempts
  /\ stage \in [Attempts -> Stages]
  /\ aborted \subseteq Attempts
  /\ retryTimer \in BOOLEAN
  /\ disposed \in BOOLEAN
  /\ phase \in Phases

\* Every unfinished, non-aborted subscription must remain reachable by the
\* watchdog and dispose. Settling an obsolete attempt must not orphan its replacement.
NoOrphanedConnection ==
  InFlight \ aborted = IF disposed THEN {} ELSE {activeConnectionController} \ {NoController}

\* sync-stream-lifecycle.ts / startSyncStreamLifecycle: before its initial connect().
Init ==
  /\ lastAttempt = 0
  /\ activeConnectionController = NoController
  /\ stage = [a \in Attempts |-> "unused"]
  /\ aborted = {}
  /\ retryTimer = FALSE
  /\ disposed = FALSE
  /\ phase = "connecting"

\* sync-stream-lifecycle.ts / connect: synchronous setup before await subscribe.
Connect ==
  /\ lastAttempt < MaxAttempts
  /\ lastAttempt' = lastAttempt + 1
  /\ activeConnectionController' = lastAttempt + 1
  /\ stage' = [stage EXCEPT ![lastAttempt + 1] = "subscribing"]
  /\ retryTimer' = FALSE
  /\ phase' = "connecting"
  /\ UNCHANGED <<aborted, disposed>>

\* sync-stream-lifecycle.ts / startSyncStreamLifecycle -> connect: first subscription.
StartSyncStreamLifecycle ==
  /\ lastAttempt = 0
  /\ Connect

\* sync-stream-lifecycle.ts / scheduleRetry: timeout callback clears retryTimer,
\* then connect assigns ownership before awaiting subscribe.
RetryTimerFires ==
  /\ ~disposed /\ retryTimer
  /\ Connect

\* sync-stream-lifecycle.ts / notifyGenerationChanged: replace a pending retry
\* immediately. Notifications with a healthy owner are unobservable here.
NotifyGenerationChanged ==
  /\ ~disposed /\ lastAttempt > 0
  /\ activeConnectionController = NoController
  /\ Connect

\* sync-stream-lifecycle.ts / watchdogTimer callback -> scheduleRetry: abort
\* the owner and retire it in the same timer turn; settlement can come later.
WatchdogAborts ==
  /\ ~disposed /\ ~retryTimer
  /\ activeConnectionController # NoController
  /\ aborted' = aborted \cup {activeConnectionController}
  /\ activeConnectionController' = NoController
  /\ retryTimer' = TRUE
  /\ phase' = "stale"
  /\ UNCHANGED <<lastAttempt, stage, disposed>>

\* sync-stream-lifecycle.ts / connect, just after await subscribe: enter the
\* read loop. This model checks ownership, not the accuracy of live publication.
SubscribeResolves(a) ==
  /\ stage[a] = "subscribing"
  /\ stage' = [stage EXCEPT ![a] = "reading"]
  /\ phase' = "live"
  /\ UNCHANGED <<lastAttempt, activeConnectionController, aborted, retryTimer, disposed>>

Finish(a, schedule, reason) ==
  /\ stage' = [stage EXCEPT ![a] = "finished"]
  /\ activeConnectionController' =
       IF schedule \/ activeConnectionController = a THEN NoController ELSE activeConnectionController
  /\ retryTimer' = IF schedule THEN TRUE ELSE retryTimer
  /\ phase' = IF schedule THEN reason ELSE phase
  /\ UNCHANGED <<lastAttempt, aborted, disposed>>

\* sync-stream-lifecycle.ts / connect: catch + finally share one JS turn.
\* A replaced attempt may fail at either await. Before the fix a late error
\* could still call scheduleRetry, which nulls the new attempt's controller.
ConnectRejects(a, reason) ==
  /\ a \in InFlight
  /\ a \in aborted => reason = "reconnecting"
  /\ Finish(a, ~disposed /\ ~retryTimer /\ (~FenceRetiredCatch \/ activeConnectionController = a), reason)

\* sync-stream-lifecycle.ts / connect: natural iterator end or return after
\* the aborted-signal check; the normal end and finally already check ownership.
StreamEnds(a) ==
  /\ stage[a] = "reading"
  /\ Finish(a, ~disposed /\ ~retryTimer /\ activeConnectionController = a, "reconnecting")

\* sync-stream-lifecycle.ts / dispose: cancel the timer and abort the owner.
\* The pointer can remain until connect's finally, but it must be aborted.
Dispose ==
  /\ ~disposed /\ lastAttempt > 0
  /\ disposed' = TRUE
  /\ aborted' = aborted \cup ({activeConnectionController} \ {NoController})
  /\ retryTimer' = FALSE
  /\ UNCHANGED <<lastAttempt, activeConnectionController, stage, phase>>

Next ==
  \/ StartSyncStreamLifecycle
  \/ RetryTimerFires
  \/ NotifyGenerationChanged
  \/ WatchdogAborts
  \/ Dispose
  \/ \E a \in Attempts : SubscribeResolves(a) \/ StreamEnds(a)
  \/ \E a \in Attempts, reason \in {"reconnecting", "auth-blocked"} : ConnectRejects(a, reason)

Spec == Init /\ [][Next]_vars
=============================================================================
