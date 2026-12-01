------------------------- MODULE ProviderOAuthPoll --------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS MaxEpisodes, MaxPolls, SingleFlight
VARIABLES episode, polling, issued, outstanding, providerConnected, catalogConnected

vars == <<episode, polling, issued, outstanding, providerConnected, catalogConnected>>

TypeOK ==
    /\ episode \in 0..MaxEpisodes
    /\ polling \in BOOLEAN
    /\ issued \in 0..MaxPolls
    /\ outstanding \subseteq 1..issued
    /\ providerConnected \in BOOLEAN
    /\ catalogConnected \in BOOLEAN

OneOutstandingPoll == Cardinality(outstanding) <= 1
NoFalseConnection == catalogConnected => providerConnected

\* provider-auth-modal.tsx: initial ProviderAuthModal render (one mounted modal).
Init ==
    /\ episode = 0
    /\ polling = FALSE
    /\ issued = 0
    /\ outstanding = {}
    /\ providerConnected = FALSE
    /\ catalogConnected = FALSE

\* provider-auth-modal.tsx: startOauth reaches code/auto view and its effect enables startProviderPolling.
EnterOAuthView ==
    /\ ~polling /\ ~catalogConnected /\ episode < MaxEpisodes
    /\ episode' = episode + 1
    /\ polling' = TRUE
    /\ UNCHANGED <<issued, outstanding, providerConnected, catalogConnected>>

\* provider-auth-modal.tsx: pollProviders begins on entry or an interval tick.
\* store.ts: refreshProviders allocates a newer generation before its first await.
BeginPoll ==
    /\ polling /\ issued < MaxPolls
    /\ ~SingleFlight \/ outstanding = {}
    /\ issued' = issued + 1
    /\ outstanding' = outstanding \cup {issued'}
    /\ UNCHANGED <<episode, polling, providerConnected, catalogConnected>>

\* store.ts: completeProviderAuthOAuth delegates OAuth completion; the environment
\* makes the resulting connection visible to future successful catalog reads.
ConnectionBecomesVisible ==
    /\ episode > 0 /\ ~providerConnected
    /\ providerConnected' = TRUE
    /\ UNCHANGED <<episode, polling, issued, outstanding, catalogConnected>>

\* store.ts: refreshProviders only publishes a current-generation success;
\* provider-auth-modal.tsx: pollProviders releases its slot in finally.
\* An unsuccessful read can settle without a publication; a later tick can retry.
SettlePoll(id, ok) ==
    /\ id \in outstanding
    /\ outstanding' = outstanding \ {id}
    /\ catalogConnected' = IF id = issued /\ ok THEN providerConnected ELSE catalogConnected
    /\ UNCHANGED <<episode, polling, issued, providerConnected>>

\* provider-auth-modal.tsx: handleBack/handleClose/connected-props effect stopProviderPolling.
\* Clearing the interval does not abort or release an outstanding refresh.
LeaveOAuthView ==
    /\ polling
    /\ polling' = FALSE
    /\ UNCHANGED <<episode, issued, outstanding, providerConnected, catalogConnected>>

Next ==
    \/ EnterOAuthView
    \/ BeginPoll
    \/ ConnectionBecomesVisible
    \/ \E id \in outstanding, ok \in BOOLEAN : SettlePoll(id, ok)
    \/ LeaveOAuthView

Spec == Init /\ [][Next]_vars
=============================================================================
