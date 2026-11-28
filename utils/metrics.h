/*
  Copyright (c) 2026 gluster-block contributors
  This file is part of gluster-block.

  This file is licensed to you under your choice of the GNU Lesser
  General Public License, version 3 or any later version (LGPLv3 or
  later), or the GNU General Public License, version 2 (GPLv2), in all
  cases as published by the Free Software Foundation.
*/

/*
 * Metrics of gluster-blockd in the Prometheus text format, for the
 * textfile collector of node_exporter (like tcmu-runner does it).
 *
 * gluster-blockd forks into the cli process (unix socket) and the server
 * process (TCP 24010); both count into one registry in shared memory set up
 * before the fork. The cli process writes it to GB_METRICS_FILE every
 * GB_METRICS_INTERVAL seconds (<file>.tmp + rename) and removes the file
 * when it stops. Without GB_METRICS_FILE nothing is counted or written.
 *
 * The state of the volumes and blocks on this host (gauges) is collected by
 * a callback every GB_METRICS_META_INTERVAL seconds: what it does not set
 * again disappears (deleted blocks).
 */

#ifndef _METRICS_H
# define _METRICS_H 1

# include <stdbool.h>
# include <stdint.h>
# include <time.h>


# define  GB_METRICS_FILE_ENV          "GB_METRICS_FILE"
# define  GB_METRICS_INTERVAL_ENV      "GB_METRICS_INTERVAL"
# define  GB_METRICS_META_INTERVAL_ENV "GB_METRICS_META_INTERVAL"
# define  GB_METRICS_INTERVAL_DEF      15
# define  GB_METRICS_META_INTERVAL_DEF 60


/* the families, in the order of the file */
typedef enum gbMetric {
  /* the daemon and the exporter */
  GB_M_INFO = 0,
  GB_M_START_TIME,
  GB_M_TIMESTAMP,
  GB_M_WRITE_ERRORS,
  GB_M_COLLECT_DURATION,
  GB_M_SERVICE_UP,

  /* requests, operations, other hosts, targetcli */
  GB_M_REQUESTS,
  GB_M_REQUEST_DURATION,
  GB_M_REMOTE_CALLS,
  GB_M_OPS_RUNNING,
  GB_M_OPS,
  GB_M_OP_DURATION,
  GB_M_TARGETCLI_RUNS,
  GB_M_TARGETCLI_DURATION,

  /* metadata and gluster */
  GB_M_META_LOCK_WAIT,
  GB_M_META_ERRORS,
  GB_M_GLFS_CACHE,
  GB_M_GLFS_INIT_ERRORS,

  /* state of the volumes and blocks on this host (collected) */
  GB_M_BLOCKS,
  GB_M_BLOCK_INFO,
  GB_M_BLOCK_SIZE,
  GB_M_BLOCK_PRIO,
  GB_M_BLOCK_TPG_ENABLED,
  GB_M_BLOCK_LOADED,
  GB_M_BLOCK_SESSIONS,
  GB_M_BLOCK_META_STATE,
  GB_M_BLOCK_HOSTS_FAILED,
  GB_M_HOST_MAINTENANCE,
  GB_M_PRIO_PATHS,
  GB_M_PEER_UP,

  GB_M_MAX
} gbMetric;


/* before the fork: the shared registry, when GB_METRICS_FILE is set */
int gbMetricsInit(const char *version);

/* in the process that writes the file: the exporter thread */
int gbMetricsStart(void (*collect)(void));

/* stop the exporter and remove the file */
void gbMetricsStop(void);

bool gbMetricsEnabled(void);

/* the daemon stops: a long collection should end early */
bool gbMetricsStopping(void);

/* seconds of the meta interval, for the collector */
int gbMetricsMetaInterval(void);

/*
 * @labels: the label pairs in the text format, 'op="create",source="cli"',
 * "" for none; values are escaped with gbMetricsLabel().
 */
void gbMetricInc(gbMetric m, const char *labels, uint64_t n);
void gbMetricSet(gbMetric m, const char *labels, double v);
void gbMetricAdd(gbMetric m, const char *labels, double v);
void gbMetricObserve(gbMetric m, const char *labels, double seconds);

/* a label value with \, " and newlines escaped, into @buf */
const char *gbMetricsLabel(const char *value, char *buf, size_t len);

/* the collected gauges: mark them stale, set them again, drop the rest */
void gbMetricsCollectBegin(void);
void gbMetricsCollectEnd(void);

/* monotonic seconds, for durations */
double gbMetricsNow(void);

/* count a request of the RPC handler @op (cli or remote) that took from @start */
void gbMetricsRequest(const char *op, double start, int exitCode);

/* a failure on the metadata of @volume: @op lock, write, read */
void gbMetricsMetaError(const char *volume, const char *op);

/* a counter of @m with the one label volume="@volume" */
void gbMetricsVolumeInc(gbMetric m, const char *volume);

/* the glfs cache: hit, miss, evict */
void gbMetricsCache(const char *result);

#endif /* _METRICS_H */
