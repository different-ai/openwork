--------------------------- MODULE WorkerTeardown ---------------------------
CONSTANT SweepWithRecord
VARIABLES phase, live, record, listed

Instances == {"old", "replacement"}
Vars == <<phase, live, record, listed>>

Init == /\ phase = "new"
        /\ live = {}
        /\ record = "none"
        /\ listed = {}

TypeOK == /\ phase \in {"new", "created", "ready", "replacing", "retiring",
                       "fallingBack", "recovered", "deleting", "afterRecorded", "sweeping", "done"}
          /\ live \subseteq Instances
          /\ record \in Instances \cup {"none"}
          /\ listed \subseteq Instances

\* ee/packages/cloud-runtime/src/orchestrator/orchestrator.ts (actions below).
\* provision: provider.create returns the initial sandbox handle.
provisionCreate == /\ phase = "new"
                   /\ phase' = "created"
                   /\ live' = {"old"}
                   /\ UNCHANGED <<record, listed>>

\* provision -> startOnInstance -> persist: commit the initial record.
provisionPersist == /\ phase = "created"
                    /\ phase' = "ready"
                    /\ record' = "old"
                    /\ UNCHANGED <<live, listed>>

\* wakeRecorded -> recycle: create a replacement for the initial sandbox.
recycleCreate == /\ phase = "ready"
                 /\ phase' = "replacing"
                 /\ live' = live \cup {"replacement"}
                 /\ UNCHANGED <<record, listed>>

\* recycle: startup and restore checks pass; persist points at the replacement.
recyclePersist == /\ phase = "replacing"
                  /\ phase' = "retiring"
                  /\ record' = "replacement"
                  /\ UNCHANGED <<live, listed>>

\* recycle: successful retirement of the old sandbox.
recycleDestroyOld == /\ phase = "retiring"
                     /\ phase' = "recovered"
                     /\ live' = live \ {"old"}
                     /\ UNCHANGED <<record, listed>>

\* recycle: startup/restore failed before persist; cleanup succeeds or rejects.
recycleCleanup == /\ phase = "replacing"
                  /\ phase' = "fallingBack"
                  /\ live' \in {live, live \ {"replacement"}}
                  /\ UNCHANGED <<record, listed>>

\* recycle -> wakeExisting -> persist: the original sandbox serves the worker again.
recycleWakeExisting == /\ phase = "fallingBack"
                       /\ phase' = "recovered"
                       /\ record' = "old"
                       /\ UNCHANGED <<live, listed>>

\* deprovision: store.get returns the worker's existing record.
deprovisionGet == /\ phase \in {"ready", "recovered"}
                  /\ phase' = "deleting"
                  /\ UNCHANGED <<live, record, listed>>

\* deprovision: provider.get then provider.destroy on the recorded sandbox.
deprovisionDestroyRecorded == /\ phase = "deleting"
                              /\ phase' = "afterRecorded"
                              /\ live' = live \ {record}
                              /\ UNCHANGED <<record, listed>>

\* deprovision: provider.list using the provider and worker ownership labels.
deprovisionList == /\ phase = "afterRecorded"
                   /\ SweepWithRecord
                   /\ phase' = "sweeping"
                   /\ listed' = live
                   /\ UNCHANGED <<live, record>>

\* deprovision: provider.destroy for each labeled sandbox from list.
deprovisionDestroyOrphan == /\ phase = "sweeping"
                            /\ \E sandbox \in listed :
                                 /\ live' = live \ {sandbox}
                                 /\ listed' = listed \ {sandbox}
                            /\ UNCHANGED <<phase, record>>

\* deprovision: eraseWorkerData has returned and the orchestrator returns.
deprovisionComplete == /\ IF SweepWithRecord THEN phase = "sweeping" /\ listed = {}
                          ELSE phase = "afterRecorded"
                       /\ phase' = "done"
                       /\ UNCHANGED <<live, record, listed>>

Next == \/ provisionCreate \/ provisionPersist \/ recycleCreate \/ recyclePersist
        \/ recycleDestroyOld \/ recycleCleanup \/ recycleWakeExisting
        \/ deprovisionGet \/ deprovisionDestroyRecorded \/ deprovisionList
        \/ deprovisionDestroyOrphan \/ deprovisionComplete

Spec == Init /\ [][Next]_Vars

NoSandboxAfterDeprovision == phase = "done" => live = {}
=============================================================================
