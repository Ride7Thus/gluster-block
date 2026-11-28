# Backlog

Planned work and ideas accepted for later.

## Host maintenance and high availability (branch `ha-maintenance`)

Take one host of a block hosting volume out of service (reboot, upgrade,
hardware work) and bring it back without I/O errors on the initiators.

Decisions:

- Scope is one block hosting volume: the hosts of a block are given at
  create, maintenance works on the blocks of that volume on the host.
- A host is drained by moving the prio (active/optimized ALUA) paths away,
  then disabling its TPGs (`tpg disable` + `targetcli saveconfig`), not by
  the ALUA standby state.
- Every phase documents its commands in README.md.

Done and documented in README.md: `hosts`, `modify ... prio-path`,
`hosts ... rebalance`, `hosts ... maintenance start|stop`.

### 1. Gluster checks

Before `maintenance start` refuse (unless `force`) when gluster would lose
the data path: a dispersed k+m volume may lose at most m bricks per
subvolume, replica 3 must keep client quorum, pending heals must be done.
Before `maintenance stop` wait for the heal of the bricks of the host.

### 2. Reboot and crash

- A host taken out with `force` while it was down still has its TPGs
  enabled in its saved configuration: gluster-blockd should disable the
  TPGs of the volumes where its host is marked MAINTENANCE when it starts.
- `reload` and `genconfig ... enable-tpg` must keep the TPGs of a host in
  maintenance disabled.

### 3. Documentation

README: the multipath settings of the initiator for the maintenance
(`no_path_retry queue`, ALUA prio, path checker interval).

### 4. Automatic failover of the prio path (later)

When a host goes down without maintenance, the blocks whose prio path was
on it keep the active/optimized ALUA group on a dead path until an admin
runs `rebalance`. gluster-blockd could detect the host failure (glusterd
peer disconnected, gluster-blockd of the host not answering) and move the
prio paths of the volume to the remaining hosts on its own, then rebalance
them again once the host is back.

Wait until the manual maintenance has been run on a real cluster.

### 5. Host weight for prio paths (later)

Today a path is either the prio path (`glfs_tg_pt_gp_ao`) or not. A weight
per host of a block hosting volume (`hosts <volname> <host> weight
<0..100>`, kept in `hosts.info`) would let `rebalance` give more prio paths
to stronger hosts and none to a host with weight 0. Decided on 2026-11-26 to
keep the binary AO/ANO model in branch `cockpit-plugin`.

## Security of the RPC of gluster-blockd

Found while reviewing the input checks of gluster-block-apid (2026-11-26),
not verified by an exploit yet:

- gluster-blockd builds the targetcli commands as `targetcli <<EOF ... EOF`
  and runs them with popen(): the delimiter is not quoted, the shell
  expands `$(...)` and backquotes in the text.
- The names in the RPC structs (block, volume, hosts, prio path, storage)
  are only checked by the cli, gluster-blockd takes them as they come.
- The inter-node program GLUSTER_BLOCK on TCP 24010 has no authentication.

Together: whoever reaches port 24010 of a node can likely run commands as
root through a block name like `x$(cmd)`. To do, in a branch of its own:

1. quote the heredoc delimiter (`<<'EOF'`) everywhere and look for other
   shell commands built from RPC input (GB_CMD_EXEC_AND_VALIDATE, popen);
2. check names and addresses in gluster-blockd on every RPC entry, cli and
   inter-node, with the rules of the cli (a shared validator in utils/);
3. a functional test that sends such names over RPC to 24010 and checks
   that they are refused and nothing runs;
4. README: port 24010 must be reachable only by the nodes of the cluster
   (firewall), until the inter-node RPC is authenticated (later: TLS or a
   shared secret between the nodes).

## Management API and Cockpit

Done in 0.5.52 (branch `cockpit-plugin`): gluster-block-apid with API v1,
cockpit-gluster-block, metrics of gluster-blockd and of the hosts, the
upgrade regression tests. Later:

- Kubernetes: a CSI driver (controller on top of the HTTP API of
  `gluster-block-apid`: CreateVolume, DeleteVolume, ControllerExpandVolume,
  GetCapacity, ListVolumes; node plugin doing the iSCSI login and
  multipath) or an operator.
- Debian/Ubuntu packages of `gluster-block-apid` and the Cockpit plugin
  (apid needs libmicrohttpd and gnutls there, the plugin a .deb of
  `cockpit/dist`).
- API: long-poll of an operation (`GET .../operations/{id}?wait=30`)
  instead of polling, and an `Idempotency-Key` header for retries of
  changes that are not idempotent by their parameters.
- Metrics: a reading of the volume state opens every started volume
  without blocks again every 4 × `GB_METRICS_META_INTERVAL` (glfs_init and
  glfs_fini, seconds each), so a cluster with many such volumes gets slow
  readings (6 volumes: about a minute in the test cluster). Better: recheck
  them much less often and mark a volume as hosting when this daemon creates
  a block on it.
- Upgrade tests with tcmu-runner upgraded too (today it is a stub and only
  checked not to be restarted).
