# Monitoring gluster-block

gluster-blockd writes its metrics in the Prometheus text format to a file;
node_exporter publishes it with its textfile collector, the same way
tcmu-runner does. Alerts and a Grafana dashboard come with the package in
`/usr/share/gluster-block/monitoring/`.

## Setup

On every gluster node:

```sh
# /etc/sysconfig/gluster-blockd
GB_METRICS_FILE="/var/lib/node_exporter/textfile_collector/gluster_block.prom"
#GB_METRICS_INTERVAL=15        # seconds between writes of the file
#GB_METRICS_META_INTERVAL=60   # seconds between readings of the volume state

systemctl restart gluster-blockd     # does not disturb the initiators
node_exporter --collector.textfile.directory=/var/lib/node_exporter/textfile_collector
```

Prometheus: scrape node_exporter of every node and load the rules, see
`/usr/share/gluster-block/monitoring/prometheus.yml`. Grafana: import
`gluster-block-dashboard.json`; it links to a dashboard tagged `tcmu-runner`
with the same host and time range (the I/O of the blocks).

The file is replaced atomically (`<file>.tmp`, rename) and removed when
gluster-blockd stops, so stale numbers are never published. Without
`GB_METRICS_FILE` nothing is counted.

## What is measured

gluster-blockd runs as two processes, one for the local cli (and
gluster-block-apid), one for the other hosts (TCP 24010). Both count into
one registry in shared memory; the first one writes the file. Counters
start at zero when the daemon starts (`gluster_block_start_time_seconds`).

### The daemon

| Metric | Type | Labels | |
|---|---|---|---|
| `gluster_block_info` | gauge | `version` | always 1 |
| `gluster_block_start_time_seconds` | gauge | | start of gluster-blockd |
| `gluster_block_metrics_timestamp_seconds` | gauge | | last write of the file |
| `gluster_block_metrics_write_errors_total` | counter | | failed writes of the file |
| `gluster_block_metrics_collect_duration_seconds` | gauge | | time the last reading of the volume state took |
| `gluster_block_service_up` | gauge | `service` | tcmu-runner, gluster-block-target, glusterd, rpcbind: 1 runs |

### Requests and operations

| Metric | Type | Labels | |
|---|---|---|---|
| `gluster_block_requests_total` | counter | `op`, `source`, `result` | requests handled; `source` cli (this host) or remote (other hosts); `result` ok, fail, confirm |
| `gluster_block_request_duration_seconds` | histogram | `op`, `source` | time to answer; long operations: until accepted |
| `gluster_block_remote_calls_total` | counter | `peer`, `result` | calls to gluster-blockd of other hosts: ok, error (refused), rpc_error, unreachable |
| `gluster_block_operations_running` | gauge | `op` | long operations in background |
| `gluster_block_operations_total` | counter | `op`, `result` | finished long operations: ok, fail |
| `gluster_block_operation_duration_seconds` | histogram | `op` | time of a long operation |
| `gluster_block_targetcli_runs_total` | counter | `result` | targetcli runs: ok, fail |
| `gluster_block_targetcli_duration_seconds` | histogram | | time of a targetcli run |

`op` is the RPC procedure (`create`, `delete_async`, `modify_size`,
`modify_prio`, `hosts`, `host_maint`, `create_v2` from other hosts...) for
requests, and the operation (`create`, `delete`, `modify-size`, `rebalance`,
`maintenance-start`, `maintenance-stop`) for long operations.

### Metadata and gluster

| Metric | Type | Labels | |
|---|---|---|---|
| `gluster_block_meta_lock_wait_seconds` | histogram | `volume` | wait for `meta.lock` of the volume: contention between hosts |
| `gluster_block_meta_errors_total` | counter | `volume`, `op` | lock, write or read of the metadata failed |
| `gluster_block_glfs_cache_total` | counter | `result` | cache of volume connections: hit, miss, evict |
| `gluster_block_glfs_init_errors_total` | counter | `volume` | connections to a volume that failed |

### State of the volumes and blocks on this host

Read every `GB_METRICS_META_INTERVAL` seconds from the metadata on the
volume and from configfs of this host, for the started volumes that have
blocks on this host (a volume without blocks is looked at again every four
readings). A block that is deleted disappears at the next reading.

| Metric | Type | Labels | |
|---|---|---|---|
| `gluster_block_blocks` | gauge | `volume` | blocks this host exports |
| `gluster_block_block_info` | gauge | `volume`, `block`, `gbid`, `ha` | 1 per block; `ha` hosts that export it |
| `gluster_block_block_size_bytes` | gauge | `volume`, `block` | size |
| `gluster_block_block_prio` | gauge | `volume`, `block` | 1: this host has the prio (active/optimized) path |
| `gluster_block_block_tpg_enabled` | gauge | `volume`, `block` | 1: the TPG of this host is enabled |
| `gluster_block_block_loaded` | gauge | `volume`, `block` | 1: the backstore is loaded in tcmu-runner |
| `gluster_block_block_sessions` | gauge | `volume`, `block` | initiators logged in through this host |
| `gluster_block_block_meta_state` | gauge | `volume`, `block`, `state` | state of this host in the metadata (CONFIGSUCCESS, CONFIGFAIL...) |
| `gluster_block_block_hosts_failed` | gauge | `volume`, `block` | hosts of the block in a failed state |
| `gluster_block_host_maintenance` | gauge | `volume`, `state` | NONE, ENTERING, MAINTENANCE, LEAVING |
| `gluster_block_prio_paths` | gauge | `volume` | prio paths on this host |
| `gluster_block_peer_up` | gauge | `volume`, `peer` | 1: gluster-blockd of the other host answers on 24010 (3 s probe) |

The reading needs glusterd on the host (`gluster volume info`).

## Alerts

`gluster-block.rules.yml`:

| Alert | When |
|---|---|
| GlusterBlockDaemonDown | the metrics of a host that had them are gone: gluster-blockd stopped |
| GlusterBlockMetricsStale | the file was not written for 3 minutes |
| GlusterBlockMetricsWriteErrors | the file can not be written |
| GlusterBlockServiceDown | tcmu-runner, glusterd or rpcbind does not run |
| GlusterBlockTargetInactive | gluster-block-target.service is not active |
| GlusterBlockNoPrioPath | no reporting host has the prio path of a block |
| GlusterBlockPeerUnreachable | gluster-blockd of another host does not answer |
| GlusterBlockTpgDisabled | a TPG is disabled although the host is not in maintenance |
| GlusterBlockBackstoreNotLoaded | a block is not loaded in tcmu-runner |
| GlusterBlockHostsFailed | hosts of a block are in a failed state in its metadata |
| GlusterBlockMaintenanceStuck | a host stays ENTERING or LEAVING for 30 minutes |
| GlusterBlockMaintenanceLong | a host is in maintenance for 12 hours (info) |
| GlusterBlockOperationsFailing | long operations failed |
| GlusterBlockTargetcliFailing | targetcli runs failed |
| GlusterBlockMetadataErrors | the metadata of a volume can not be locked, read or written |

They are tested with `promtool test rules`
(`tests/compat/monitoring/rules.test.yml`); `tests/compat/monitoring-check.sh`
checks the rules, the example configuration, the dashboard and metrics files
in containers, CI runs it on the files of the functional tests.

## Without Prometheus

`gluster-block hosts <volume> [<host>] metrics [--json]` reads the metrics
files of the hosts of a volume through gluster-blockd of each host (port
24010): tcmu-runner (`metrics_file` of `/etc/tcmu/tcmu.conf`),
gluster-blockd (`GB_METRICS_FILE`) and `lio.prom` next to the tcmu-runner
file, only the lines of the blocks of the volume and of the host.
gluster-block-apid serves the same as `GET
/api/v1/volumes/<volume>/hosts/<host>/metrics`, the Cockpit plugin shows it
in its metrics tab. Hosts with an older gluster-blockd answer `old-version`.

## Troubleshooting

- No file: `GB_METRICS_FILE` must be an absolute path in a directory that
  exists; gluster-blockd logs `metrics: writing ... failed` once per kind of
  error and counts them.
- No volume state: the reading needs glusterd and the volume started; see
  `gluster_block_metrics_collect_duration_seconds` and the log of
  gluster-blockd.
- Many blocks: about 10 series per block; more than 16384 series are not
  counted (logged once).
