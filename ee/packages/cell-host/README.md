# Cell host

`cell-host` runs a bundled cell worker on workerd. It accepts the same `index.js` and `wrangler.json` bundle directory as `celld dev`. It does not build the app, change its bundle, migrate its data, or change the default host. Use Node 24.24.0 and workerd **1.20261205.1** on Linux or macOS. Set `WORKERD_BIN` to the executable or put `workerd` on `PATH`.

## Local disk

```sh
cell-host version
cell-host dev ./bundle --host 127.0.0.1 --port 8787 --logs
cell-host dev ./bundle --data-dir ./dev-state --clean
cell-host config ./bundle --kind standalone --out ./standalone.capnp
cell-host config ./bundle --kind deployment --out ./deployment.capnp
cell-host config ./bundle --kind node --service openwork-artifact-storage --out ./node.capnp
```

`dev` needs no bucket. It keeps SQLite state in `bundle/.cell-host/dev` unless `--data-dir` is set. Stop the previous process before using `--clean`; cleaning deletes its local cell data. Do not share a state directory between processes or start a cluster on a standalone directory. Standalone configs merge `.dev.vars` over text vars from `wrangler.json`. Deployment configs use only the latter. A generated worker config embeds `index.js` by relative path: keep the bundle at that path until workerd has read the config. Config files are written with mode 0600. Treat the bundle, generated configs and published deployment records as secrets when vars contain tokens.

The wrapper sets up Node `require` before loading the bundle and exposes its default export and object classes. Text vars and local Durable Object bindings are supported. Names must be stable: a namespace is `cells:v1:<script UTF-8 byte length>:<script>:<class>`. Reusing a name preserves its ID, not its data. The two hosts' storage formats are different.

## A fleet

Provision one private S3-compatible bucket or prefix per fleet. Only trusted nodes and publishers may write it: publishing a deployment grants code execution on every node. Mount the same secret text key (at least 32 bytes, without trailing whitespace) on every node. Set exactly one of `WORKERD_CLUSTER_KEY` and `WORKERD_CLUSTER_KEY_FILE`. Supply `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`, `AWS_REGION` and, for a custom S3 endpoint, `AWS_ENDPOINT_URL`. The lease and cell inspection commands use these environment credentials, not a profile or instance metadata.

```sh
export FLEET=s3://my-cell-bucket/artifact
export WORKERD_CLUSTER_KEY_FILE=/run/secrets/workerd-cluster-key
cell-host deploy ./bundle --bucket "$FLEET" --dry-run --json
cell-host deploy ./bundle --bucket "$FLEET" --json
cell-host node --service openwork-artifact-storage --bucket "$FLEET" \
  --listen 10.0.0.11:8080 --cluster-addr 10.0.0.11:7000 \
  --data-dir /var/lib/cell-host
cell-host ready --cluster-addr 10.0.0.11:7000 --url http://10.0.0.11:8080 --timeout-ms 30000
```

`deploy` also accepts `--endpoint URL` and `--region R`. It publishes the deployment under the bundle's script name and prints workerd's version digest and catalog revision. `--dry-run` compiles the embedded config without contacting the bucket. Both version and revision are `null`: deploy normalizes the compiled config before hashing it, and workerd has no offline publish-version command. The hash of `compile --config-only` output is not the published version. This does not instantiate the worker, verify credentials, check other deployments for conflicts, or predict a revision.

Run each node under a supervisor with its own writable disk directory. Give it a dedicated private peer address, and use `--advertise HOST:PORT` behind NAT. Keep the peer port off public ingress: the shared key authenticates connections but does not encrypt traffic. Use a private encrypted network between nodes. Put a TLS reverse proxy or load balancer in front of the application HTTP listener. `ready` checks the peer listener's `GET /ready` and, with `--url`, the application's `/health`. A ready peer alone does not prove the deployment loaded. `--logs` enables workerd's verbose logging. The serving process is workerd itself; it receives the supervisor's signals directly.

Cluster nodes default to `--outbound public`. To grant the worker authority to fetch internal and loopback endpoints, set `--outbound public,private,local` on **every node**, not on the deployment. This is the default only for standalone development. For narrower access, use CIDR ranges such as `--outbound public,127.0.0.1/32`. Workerd's `private` category includes `local`; `local` also includes Unix sockets. The deployment uses the node's `internet` service and cannot define its own service named `internet`.

### Inspect cells and leases

```sh
cell-host ids --script openwork-artifact-storage --class ArtifactDatabase 'org_example/cob_example'
cell-host ids --script openwork-artifact-storage --class ArtifactDatabase --names-file names.txt
cell-host cells --bucket "$FLEET" --script openwork-artifact-storage --class ArtifactDatabase --json
cell-host nodes --bucket "$FLEET" --json
```

`ids` works offline and writes one tab-separated ID/name pair per line. `cells` lists stored IDs in the class's bucket directory, not logical names or resident objects. `nodes` lists lease ID, advertised address, expiry (epoch milliseconds in JSON), draining status and freshness at observation time. Expired records may remain in the bucket. Both inspectors accept `--endpoint URL` and need only read access. A fresh lease is not an application health check. Workerd does not report per-node memory or resident cell counts here.

### Rolling out and recovering

1. Publish the bundle. **Running nodes keep their old code.** Each reads the deployment catalog only at startup.
2. SIGTERM one node, restart it and check both readiness endpoints before moving to the next. Set the supervisor's termination grace above workerd's shutdown delay plus its stop timeout (8 seconds by default). Old and new code must interoperate in either direction and read one another's data. Keep all nodes on the same workerd binary version: its experimental peer protocol can change across releases.
3. To roll back code, republish the earlier bundle, then roll the nodes again. This does not undo writes. Clients reconnect WebSockets after handoff and retry transient request failures with application-level idempotency. No response is not proof that a write failed.

Each object has one leader. Requests entering a different node go to that leader. Normal confirmed writes wait for the bucket and an epoch check before the output gate opens. Bucket latency affects acknowledgement latency; losing the bucket is a different failure from losing a node's disk. Workerd does not rebalance objects automatically. After an abrupt kill, expect to wait for the old leader's lease (20 seconds). Handing off on SIGTERM avoids that wait but closes accepted WebSockets.

On loopback with two workerd processes and a single RustFS process, the integration tests recovered 25 acknowledged writes through the survivor in 19.4 seconds after SIGKILL. Deleting the only node's entire disk and using a new node recovered its row in 20.1 seconds. In a graceful handoff the largest gap between confirmed writes was 563 ms; one request lost its connection, the socket closed with code 1006, and a replacement echoed a message. A publish, roll and rollback had a 636 ms maximum gap, four unsuccessful requests and 430 confirmed writes, all present afterwards. These are single-run observations on small objects, not production latency or bucket-loss guarantees.

Workerd references for this release: [cluster config, deployment rules, network and shutdown](https://github.com/cloudflare/workerd/blob/v1.20261205.1/src/workerd/server/workerd.capnp), [lease timing](https://github.com/cloudflare/workerd/blob/v1.20261205.1/src/workerd/server/cluster/logic/lease.rs), [commit acknowledgement](https://github.com/cloudflare/workerd/blob/v1.20261205.1/src/workerd/server/cluster/leader.rs), [lease contents](https://github.com/cloudflare/workerd/blob/v1.20261205.1/src/workerd/server/cluster/registry.rs), [rolling updates and protocol compatibility](https://github.com/cloudflare/workerd/blob/v1.20261205.1/samples/kubernetes/README.md), [cluster limitations](https://workerd.dev/docs/limitations/#clusters).

## Checks

`pnpm --filter @openwork-ee/cell-host test` needs no host binaries. `pnpm --filter @openwork-ee/cell-host test:local` runs real processes. Set `WORKERD_BIN`, `RUSTFS_BIN`, and `CELLD_BIN` to executable paths. For celld the test uses `CELLD_ESBUILD`, the runner workspace's esbuild, or `esbuild` on `PATH`. The tests start isolated services on loopback with disposable disk directories and bucket credentials. Missing binaries cause the corresponding tests to skip.

## Moving cells between hosts


See [src/transfer/README.md](src/transfer/README.md): the transfer protocol the apps serve, the `cell-transfer` command, and the runbooks for a host move, a backup and a restore.

## Shared runner pair

The runner can also serve artifacts and Cloud chats. Each worker keeps its original script, class, SQLite identity and token. The node listens privately on 8080 for the runner, 8081 for artifacts and 10000 for chat. Port 7000 stays private for peers. The runner can reach public and private networks, excluding loopback. Artifacts can reach public addresses. The only chat destination is the callback relay on 127.0.0.1:8789.

Use the same `WORKERD_SHARED_FLEET` value in the repository variables and the runner service, advancing from `dedicated` (default) to `artifacts` to `all`. The artifact and chat publishers use `cell-host deploy --shared` against the runner catalog. The runner stays at its original prefix and needs no data copy. The publishers queue rolls together. A roll reloads every bundle. Monitor each node for `Shared workers ready` and the scheduled health check for failed probes.

For each move, first verify that Den supports the new address and that a recent backup exists. Wait for pending deployments to finish. Keep Den pointed at the dedicated service while staging.

1. Set the repository variable for this stage. Run the artifact workflow with `publish_only=true` or the Cloud chat workflow with `action=publish_only`. For chat, supply the dedicated service's `CHAT_DEN_ADDRESS`, `CHAT_GATEWAY_ADDRESS`, `OPENWORK_CHAT_ORG_ID` and `OPENWORK_CHAT_DEN_TOKEN` to the runner through the secret store. Keep the runner's existing cluster key.
2. Set the runner service mode and roll the pair. Confirm two fresh leases and health on every listener. Keep the new listener free of application traffic until the copy is verified.
3. With the runner bucket URL and AWS environment described above, run `node ee/packages/cell-host/src/shared-copy.mjs artifact-storage` or substitute `cloud-chats`. The source must be the sibling prefix of that name. Confirm the inventory, an empty destination namespace and no pending alarms. Drain active operations and suspend the source for the final copy. Wait for its leases to expire.
4. Repeat with `--apply`. The command only creates missing keys, compares each destination object to the frozen source and checks both inventories. It refuses pending alarms, live source nodes and conflicting data. Never import into a serving namespace. Keep the dedicated prefix intact.
5. After all objects verify, change only Den's `DEN_ARTIFACT_STORAGE_WORKERD_URL` or `OPENWORK_CHAT_CELL_URL` to the corresponding private runner listener and roll Den. Verify existing reads and a synthetic write. Keep the old service suspended.

Before the first destination write, rollback can reconnect the unchanged source. Once the destination accepts writes or alarms, keep it authoritative and roll back code in place. Switching to the old prefix would discard new writes.
