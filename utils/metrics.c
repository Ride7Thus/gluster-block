/*
  Copyright (c) 2026 gluster-block contributors
  This file is part of gluster-block.

  This file is licensed to you under your choice of the GNU Lesser
  General Public License, version 3 or any later version (LGPLv3 or
  later), or the GNU General Public License, version 2 (GPLv2), in all
  cases as published by the Free Software Foundation.
*/

# define   _GNU_SOURCE

# include  <errno.h>
# include  <fcntl.h>
# include  <math.h>
# include  <pthread.h>
# include  <stdarg.h>
# include  <stdio.h>
# include  <stdlib.h>
# include  <string.h>
# include  <sys/mman.h>
# include  <sys/stat.h>
# include  <unistd.h>

# include  "common.h"
# include  "utils.h"
# include  "metrics.h"


# define  GB_M_SERIES_MAX   16384     /* 500 blocks x 10 gauges fit easily */
# define  GB_M_LABELS       224
# define  GB_M_BUCKETS_MAX  14


typedef enum gbMetricType {
  GB_MT_COUNTER,
  GB_MT_GAUGE,
  GB_MT_HISTOGRAM,
} gbMetricType;


typedef struct gbFamily {
  const char   *name;
  const char   *help;
  gbMetricType  type;
  const double *buckets;
  int           nbuckets;
  bool          collected;    /* set by the collector, dropped when stale */
} gbFamily;


static const double gbBucketsRequest[] = {
  0.005, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 300
};
static const double gbBucketsOp[] = {
  1, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 7200
};
static const double gbBucketsTargetcli[] = {
  0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60
};
static const double gbBucketsLock[] = {
  0.001, 0.01, 0.1, 0.5, 1, 5, 10, 30, 60, 120
};

# define  GB_BUCKETS(b)  b, (int)(sizeof(b) / sizeof(b[0]))


static const gbFamily gbFamilies[GB_M_MAX] = {
  [GB_M_INFO] = {"gluster_block_info",
    "Version of gluster-blockd, always 1", GB_MT_GAUGE},
  [GB_M_START_TIME] = {"gluster_block_start_time_seconds",
    "Unix time gluster-blockd started", GB_MT_GAUGE},
  [GB_M_TIMESTAMP] = {"gluster_block_metrics_timestamp_seconds",
    "Unix time this file was written", GB_MT_GAUGE},
  [GB_M_WRITE_ERRORS] = {"gluster_block_metrics_write_errors_total",
    "Failed writes of this file", GB_MT_COUNTER},
  [GB_M_COLLECT_DURATION] = {"gluster_block_metrics_collect_duration_seconds",
    "Time the last collection of the volume and block state took", GB_MT_GAUGE},
  [GB_M_SERVICE_UP] = {"gluster_block_service_up",
    "1 when the service runs on this host", GB_MT_GAUGE, NULL, 0, true},

  [GB_M_REQUESTS] = {"gluster_block_requests_total",
    "Requests handled, source cli (local) or remote (other hosts), "
    "result ok, fail or confirm", GB_MT_COUNTER},
  [GB_M_REQUEST_DURATION] = {"gluster_block_request_duration_seconds",
    "Time to answer a request (long operations: until they are accepted)",
    GB_MT_HISTOGRAM, GB_BUCKETS(gbBucketsRequest)},
  [GB_M_REMOTE_CALLS] = {"gluster_block_remote_calls_total",
    "Calls to gluster-blockd of other hosts, result ok, error (it refused), "
    "rpc_error or unreachable", GB_MT_COUNTER},
  [GB_M_OPS_RUNNING] = {"gluster_block_operations_running",
    "Long operations running in background", GB_MT_GAUGE},
  [GB_M_OPS] = {"gluster_block_operations_total",
    "Long operations finished, result ok or fail", GB_MT_COUNTER},
  [GB_M_OP_DURATION] = {"gluster_block_operation_duration_seconds",
    "Time a long operation took", GB_MT_HISTOGRAM, GB_BUCKETS(gbBucketsOp)},
  [GB_M_TARGETCLI_RUNS] = {"gluster_block_targetcli_runs_total",
    "Runs of targetcli, result ok or fail", GB_MT_COUNTER},
  [GB_M_TARGETCLI_DURATION] = {"gluster_block_targetcli_duration_seconds",
    "Time a run of targetcli took", GB_MT_HISTOGRAM,
    GB_BUCKETS(gbBucketsTargetcli)},

  [GB_M_META_LOCK_WAIT] = {"gluster_block_meta_lock_wait_seconds",
    "Time spent waiting for the metadata lock of a volume", GB_MT_HISTOGRAM,
    GB_BUCKETS(gbBucketsLock)},
  [GB_M_META_ERRORS] = {"gluster_block_meta_errors_total",
    "Failures on the metadata of a volume, op lock or write", GB_MT_COUNTER},
  [GB_M_GLFS_CACHE] = {"gluster_block_glfs_cache_total",
    "Lookups in the cache of volume connections, result hit, miss or evict",
    GB_MT_COUNTER},
  [GB_M_GLFS_INIT_ERRORS] = {"gluster_block_glfs_init_errors_total",
    "Failed connections to a volume", GB_MT_COUNTER},

  [GB_M_BLOCKS] = {"gluster_block_blocks",
    "Block devices of the volume this host exports", GB_MT_GAUGE, NULL, 0, true},
  [GB_M_BLOCK_INFO] = {"gluster_block_block_info",
    "A block device this host exports, always 1", GB_MT_GAUGE, NULL, 0, true},
  [GB_M_BLOCK_SIZE] = {"gluster_block_block_size_bytes",
    "Size of the block device", GB_MT_GAUGE, NULL, 0, true},
  [GB_M_BLOCK_PRIO] = {"gluster_block_block_prio",
    "1 when this host has the prio (active/optimized) path of the block",
    GB_MT_GAUGE, NULL, 0, true},
  [GB_M_BLOCK_TPG_ENABLED] = {"gluster_block_block_tpg_enabled",
    "1 when the TPG of this host is enabled for the block", GB_MT_GAUGE, NULL,
    0, true},
  [GB_M_BLOCK_LOADED] = {"gluster_block_block_loaded",
    "1 when the backstore of the block is loaded in tcmu-runner", GB_MT_GAUGE,
    NULL, 0, true},
  [GB_M_BLOCK_SESSIONS] = {"gluster_block_block_sessions",
    "Initiators logged in to the block through this host", GB_MT_GAUGE, NULL,
    0, true},
  [GB_M_BLOCK_META_STATE] = {"gluster_block_block_meta_state",
    "State of this host in the metadata of the block, always 1", GB_MT_GAUGE,
    NULL, 0, true},
  [GB_M_BLOCK_HOSTS_FAILED] = {"gluster_block_block_hosts_failed",
    "Hosts of the block in a failed state in its metadata", GB_MT_GAUGE, NULL,
    0, true},
  [GB_M_HOST_MAINTENANCE] = {"gluster_block_host_maintenance",
    "Maintenance state of this host on the volume, always 1", GB_MT_GAUGE,
    NULL, 0, true},
  [GB_M_PRIO_PATHS] = {"gluster_block_prio_paths",
    "Prio paths of the volume on this host", GB_MT_GAUGE, NULL, 0, true},
  [GB_M_PEER_UP] = {"gluster_block_peer_up",
    "1 when gluster-blockd of the other host answers on port 24010",
    GB_MT_GAUGE, NULL, 0, true},
};


typedef struct gbSeries {
  uint8_t  used;              /* 0 free, 1 used, 2 dropped (probe on) */
  uint8_t  family;
  uint8_t  stale;
  char     labels[GB_M_LABELS];
  double   value;             /* counter, gauge */
  uint64_t count;             /* histogram */
  double   sum;
  uint64_t buckets[GB_M_BUCKETS_MAX];    /* cumulative */
} gbSeries;


typedef struct gbRegistry {
  pthread_mutex_t lock;       /* process shared, robust */
  bool            full;       /* logged once */
  gbSeries        series[GB_M_SERIES_MAX];
} gbRegistry;


static gbRegistry *gbReg;
static char *gbMetricsFile;
static int gbMetricsInterval = GB_METRICS_INTERVAL_DEF;
static int gbMetricsMetaIntervalSec = GB_METRICS_META_INTERVAL_DEF;

static pthread_t gbExporter;
static bool gbExporterRunning;
static pthread_mutex_t gbStopLock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t gbStopCv = PTHREAD_COND_INITIALIZER;
static bool gbStopping;
static void (*gbCollect)(void);


bool
gbMetricsEnabled(void)
{
  return gbReg != NULL;
}


bool
gbMetricsStopping(void)
{
  return __atomic_load_n(&gbStopping, __ATOMIC_ACQUIRE);
}


int
gbMetricsMetaInterval(void)
{
  return gbMetricsMetaIntervalSec;
}


double
gbMetricsNow(void)
{
  struct timespec ts;

  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec + ts.tv_nsec / 1e9;
}


static int
gbEnvSec(const char *name, int def, int min, int max)
{
  const char *v = getenv(name);
  char *end = NULL;
  long n;

  if (!v || !*v) {
    return def;
  }
  n = strtol(v, &end, 10);
  if (*end || n < min || n > max) {
    LOG("mgmt", GB_LOG_WARNING, "%s=%s is not %d..%d, using %d", name, v,
        min, max, def);
    return def;
  }
  return (int)n;
}


static void
gbRegLock(void)
{
  if (pthread_mutex_lock(&gbReg->lock) == EOWNERDEAD) {
    /* the other process died holding it: the counters are still usable */
    pthread_mutex_consistent(&gbReg->lock);
  }
}


static void
gbRegUnlock(void)
{
  pthread_mutex_unlock(&gbReg->lock);
}


static uint32_t
gbHash(gbMetric m, const char *labels)
{
  uint32_t h = 2166136261u ^ (uint32_t)m;

  for (; *labels; labels++) {
    h = (h ^ (uint8_t)*labels) * 16777619u;
  }
  return h;
}


/* the series of @m with @labels, created when missing; under the lock */
static gbSeries *
gbSeriesGet(gbMetric m, const char *labels)
{
  uint32_t i = gbHash(m, labels) % GB_M_SERIES_MAX;
  gbSeries *dropped = NULL;
  size_t n;


  if (strlen(labels) >= GB_M_LABELS) {
    return NULL;
  }
  for (n = 0; n < GB_M_SERIES_MAX; n++, i = (i + 1) % GB_M_SERIES_MAX) {
    gbSeries *s = &gbReg->series[i];

    if (s->used == 1 && s->family == m && !strcmp(s->labels, labels)) {
      return s;
    }
    if (s->used == 2 && !dropped) {
      dropped = s;
    }
    if (!s->used) {
      break;
    }
  }
  if (!dropped) {
    if (n == GB_M_SERIES_MAX) {
      if (!gbReg->full) {
        gbReg->full = true;
        LOG("mgmt", GB_LOG_WARNING, "metrics: more than %d series, new "
            "ones are not counted", GB_M_SERIES_MAX);
      }
      return NULL;
    }
    dropped = &gbReg->series[i];
  }

  memset(dropped, 0, sizeof(*dropped));
  dropped->used = 1;
  dropped->family = m;
  memcpy(dropped->labels, labels, strlen(labels) + 1);
  return dropped;
}


void
gbMetricInc(gbMetric m, const char *labels, uint64_t n)
{
  gbSeries *s;

  if (!gbReg) {
    return;
  }
  gbRegLock();
  if ((s = gbSeriesGet(m, labels))) {
    s->value += n;
  }
  gbRegUnlock();
}


void
gbMetricSet(gbMetric m, const char *labels, double v)
{
  gbSeries *s;

  if (!gbReg) {
    return;
  }
  gbRegLock();
  if ((s = gbSeriesGet(m, labels))) {
    s->value = v;
    s->stale = 0;
  }
  gbRegUnlock();
}


void
gbMetricAdd(gbMetric m, const char *labels, double v)
{
  gbSeries *s;

  if (!gbReg) {
    return;
  }
  gbRegLock();
  if ((s = gbSeriesGet(m, labels))) {
    s->value += v;
  }
  gbRegUnlock();
}


void
gbMetricObserve(gbMetric m, const char *labels, double seconds)
{
  const gbFamily *f = &gbFamilies[m];
  gbSeries *s;
  int b;

  if (!gbReg || f->type != GB_MT_HISTOGRAM) {
    return;
  }
  if (seconds < 0 || isnan(seconds)) {
    seconds = 0;
  }
  gbRegLock();
  if ((s = gbSeriesGet(m, labels))) {
    for (b = 0; b < f->nbuckets && b < GB_M_BUCKETS_MAX; b++) {
      if (seconds <= f->buckets[b]) {
        s->buckets[b]++;
      }
    }
    s->count++;
    s->sum += seconds;
  }
  gbRegUnlock();
}


const char *
gbMetricsLabel(const char *value, char *buf, size_t len)
{
  size_t o = 0;

  if (!len) {
    return "";
  }
  for (; value && *value && o + 2 < len; value++) {
    if (*value == '\\' || *value == '"') {
      buf[o++] = '\\';
      buf[o++] = *value;
    } else if (*value == '\n') {
      buf[o++] = '\\';
      buf[o++] = 'n';
    } else {
      buf[o++] = *value;
    }
  }
  buf[o] = '\0';
  return buf;
}


void
gbMetricsCollectBegin(void)
{
  size_t i;

  if (!gbReg) {
    return;
  }
  gbRegLock();
  for (i = 0; i < GB_M_SERIES_MAX; i++) {
    gbSeries *s = &gbReg->series[i];

    if (s->used == 1 && gbFamilies[s->family].collected) {
      s->stale = 1;
    }
  }
  gbRegUnlock();
}


void
gbMetricsCollectEnd(void)
{
  size_t i;

  if (!gbReg) {
    return;
  }
  gbRegLock();
  for (i = 0; i < GB_M_SERIES_MAX; i++) {
    gbSeries *s = &gbReg->series[i];

    if (s->used == 1 && s->stale) {
      s->used = 2;      /* keep the probe chain of the others intact */
    }
  }
  gbRegUnlock();
}


void
gbMetricsRequest(const char *op, double start, int exitCode)
{
  char labels[160];
  char name[64];
  const char *source = "remote";
  const char *result;
  size_t n;


  if (!gbReg) {
    return;
  }
  snprintf(name, sizeof(name), "%s", op);
  n = strlen(name);
  if (n > 4 && !strcmp(name + n - 4, "_cli")) {
    name[n - 4] = '\0';
    source = "cli";
  }
  result = !exitCode ? "ok" : (exitCode == GB_CONFIRM_REQUIRED ? "confirm" : "fail");

  snprintf(labels, sizeof(labels), "op=\"%s\",source=\"%s\",result=\"%s\"",
           name, source, result);
  gbMetricInc(GB_M_REQUESTS, labels, 1);
  snprintf(labels, sizeof(labels), "op=\"%s\",source=\"%s\"", name, source);
  gbMetricObserve(GB_M_REQUEST_DURATION, labels, gbMetricsNow() - start);
}


void
gbMetricsMetaError(const char *volume, const char *op)
{
  char vol[300];
  char labels[360];

  if (!gbReg) {
    return;
  }
  snprintf(labels, sizeof(labels), "volume=\"%s\",op=\"%s\"",
           gbMetricsLabel(volume, vol, sizeof(vol)), op);
  gbMetricInc(GB_M_META_ERRORS, labels, 1);
}


void
gbMetricsVolumeInc(gbMetric m, const char *volume)
{
  char vol[300];
  char labels[320];

  if (!gbReg) {
    return;
  }
  snprintf(labels, sizeof(labels), "volume=\"%s\"",
           gbMetricsLabel(volume, vol, sizeof(vol)));
  gbMetricInc(m, labels, 1);
}


void
gbMetricsCache(const char *result)
{
  char labels[64];

  if (!gbReg) {
    return;
  }
  snprintf(labels, sizeof(labels), "result=\"%s\"", result);
  gbMetricInc(GB_M_GLFS_CACHE, labels, 1);
}


/* ------------------------------------------------------------------------
 * the file
 * ------------------------------------------------------------------------ */

typedef struct gbBuf {
  char   *p;
  size_t  len;
  size_t  cap;
  bool    failed;
} gbBuf;


static void
gbPrintf(gbBuf *b, const char *fmt, ...)
{
  va_list ap;
  int n;

  if (b->failed) {
    return;
  }
  for (;;) {
    va_start(ap, fmt);
    n = vsnprintf(b->p ? b->p + b->len : NULL, b->p ? b->cap - b->len : 0, fmt, ap);
    va_end(ap);
    if (n < 0) {
      b->failed = true;
      return;
    }
    if (b->p && (size_t)n < b->cap - b->len) {
      b->len += n;
      return;
    }
    {
      size_t cap = b->cap ? b->cap * 2 : 65536;
      char *p;

      while (cap < b->len + n + 1) {
        cap *= 2;
      }
      if (!(p = realloc(b->p, cap))) {
        b->failed = true;
        return;
      }
      b->p = p;
      b->cap = cap;
    }
  }
}


/* "{a="1",le="0.5"}" from the labels of a series and one more pair */
static void
gbPrintLabels(gbBuf *b, const char *labels, const char *extra)
{
  if (!*labels && !extra) {
    return;
  }
  gbPrintf(b, "{%s%s%s}", labels, *labels && extra ? "," : "", extra ? extra : "");
}


static void
gbFormat(gbBuf *b)
{
  int m;
  size_t i;
  int k;
  char le[48];


  gbRegLock();
  for (m = 0; m < GB_M_MAX; m++) {
    const gbFamily *f = &gbFamilies[m];
    bool header = false;

    for (i = 0; i < GB_M_SERIES_MAX; i++) {
      gbSeries *s = &gbReg->series[i];

      if (s->used != 1 || s->family != m) {
        continue;
      }
      if (!header) {
        gbPrintf(b, "# HELP %s %s\n# TYPE %s %s\n", f->name, f->help, f->name,
                 f->type == GB_MT_COUNTER ? "counter" :
                 (f->type == GB_MT_GAUGE ? "gauge" : "histogram"));
        header = true;
      }
      if (f->type != GB_MT_HISTOGRAM) {
        gbPrintf(b, "%s", f->name);
        gbPrintLabels(b, s->labels, NULL);
        gbPrintf(b, " %.15g\n", s->value);
        continue;
      }
      for (k = 0; k < f->nbuckets && k < GB_M_BUCKETS_MAX; k++) {
        snprintf(le, sizeof(le), "le=\"%g\"", f->buckets[k]);
        gbPrintf(b, "%s_bucket", f->name);
        gbPrintLabels(b, s->labels, le);
        gbPrintf(b, " %llu\n", (unsigned long long)s->buckets[k]);
      }
      gbPrintf(b, "%s_bucket", f->name);
      gbPrintLabels(b, s->labels, "le=\"+Inf\"");
      gbPrintf(b, " %llu\n", (unsigned long long)s->count);
      gbPrintf(b, "%s_sum", f->name);
      gbPrintLabels(b, s->labels, NULL);
      gbPrintf(b, " %.9g\n", s->sum);
      gbPrintf(b, "%s_count", f->name);
      gbPrintLabels(b, s->labels, NULL);
      gbPrintf(b, " %llu\n", (unsigned long long)s->count);
    }
  }
  gbRegUnlock();
}


static int
gbWriteFile(void)
{
  gbBuf b = {0};
  char *tmp = NULL;
  int fd = -1;
  int ret = -1;
  size_t off = 0;
  ssize_t n;


  /* the daemon stops: the file is removed, do not write it again */
  if (gbMetricsStopping()) {
    return 0;
  }
  gbMetricSet(GB_M_TIMESTAMP, "", (double)time(NULL));
  gbFormat(&b);
  if (b.failed || GB_ASPRINTF(&tmp, "%s.tmp", gbMetricsFile) == -1) {
    goto out;
  }
  fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
  if (fd < 0) {
    goto out;
  }
  while (off < b.len) {
    n = write(fd, b.p + off, b.len - off);
    if (n < 0) {
      if (errno == EINTR) {
        continue;
      }
      goto out;
    }
    off += n;
  }
  if (close(fd)) {
    fd = -1;
    goto out;
  }
  fd = -1;
  if (gbMetricsStopping()) {
    unlink(tmp);
    ret = 0;
    goto out;
  }
  if (rename(tmp, gbMetricsFile)) {
    goto out;
  }
  /* the stop removed the file meanwhile: it stays removed */
  if (gbMetricsStopping()) {
    unlink(gbMetricsFile);
  }
  ret = 0;

 out:
  if (ret) {
    static int lastErr;

    /* once per kind of failure, the counter tells how often */
    if (errno != lastErr) {
      lastErr = errno;
      LOG("mgmt", GB_LOG_WARNING, "metrics: writing %s failed[%s]",
          gbMetricsFile, strerror(errno));
    }
    gbMetricInc(GB_M_WRITE_ERRORS, "", 1);
    if (fd >= 0) {
      close(fd);
    }
    if (tmp) {
      unlink(tmp);
    }
  }
  free(b.p);
  GB_FREE(tmp);
  return ret;
}


static void *
gbExporterProc(void *arg)
{
  double nextCollect = 0;
  struct timespec ts;
  double start;


  for (;;) {
    /* the counters at once, the state when it was collected */
    gbWriteFile();
    if (gbCollect && gbMetricsNow() >= nextCollect) {
      start = gbMetricsNow();
      gbMetricsCollectBegin();
      gbCollect();
      gbMetricsCollectEnd();
      gbMetricSet(GB_M_COLLECT_DURATION, "", gbMetricsNow() - start);
      nextCollect = gbMetricsNow() + gbMetricsMetaIntervalSec;
      gbWriteFile();
    }

    pthread_mutex_lock(&gbStopLock);
    clock_gettime(CLOCK_REALTIME, &ts);
    ts.tv_sec += gbMetricsInterval;
    while (!gbStopping &&
           pthread_cond_timedwait(&gbStopCv, &gbStopLock, &ts) != ETIMEDOUT) {
      ;
    }
    if (gbStopping) {
      pthread_mutex_unlock(&gbStopLock);
      break;
    }
    pthread_mutex_unlock(&gbStopLock);
  }

  return NULL;
}


int
gbMetricsInit(const char *version)
{
  const char *file = getenv(GB_METRICS_FILE_ENV);
  pthread_mutexattr_t attr;
  char labels[96];
  char v[64];
  void *mem;


  if (!file || !*file) {
    return 0;
  }
  if (file[0] != '/') {
    LOG("mgmt", GB_LOG_ERROR, "%s=%s is no absolute path, no metrics",
        GB_METRICS_FILE_ENV, file);
    return -1;
  }
  gbMetricsInterval = gbEnvSec(GB_METRICS_INTERVAL_ENV, GB_METRICS_INTERVAL_DEF,
                               1, 3600);
  gbMetricsMetaIntervalSec = gbEnvSec(GB_METRICS_META_INTERVAL_ENV,
                                      GB_METRICS_META_INTERVAL_DEF, 5, 86400);

  mem = mmap(NULL, sizeof(gbRegistry), PROT_READ | PROT_WRITE,
             MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  if (mem == MAP_FAILED) {
    LOG("mgmt", GB_LOG_ERROR, "metrics: mmap of %zu bytes failed[%s]",
        sizeof(gbRegistry), strerror(errno));
    return -1;
  }
  if (GB_STRDUP(gbMetricsFile, file) < 0) {
    munmap(mem, sizeof(gbRegistry));
    return -1;
  }

  gbReg = mem;
  pthread_mutexattr_init(&attr);
  pthread_mutexattr_setpshared(&attr, PTHREAD_PROCESS_SHARED);
  pthread_mutexattr_setrobust(&attr, PTHREAD_MUTEX_ROBUST);
  pthread_mutex_init(&gbReg->lock, &attr);
  pthread_mutexattr_destroy(&attr);

  snprintf(labels, sizeof(labels), "version=\"%s\"",
           gbMetricsLabel(version, v, sizeof(v)));
  gbMetricSet(GB_M_INFO, labels, 1);
  gbMetricSet(GB_M_START_TIME, "", (double)time(NULL));
  gbMetricInc(GB_M_WRITE_ERRORS, "", 0);

  LOG("mgmt", GB_LOG_INFO, "metrics: %s every %d s, volume state every %d s",
      gbMetricsFile, gbMetricsInterval, gbMetricsMetaIntervalSec);
  return 0;
}


int
gbMetricsStart(void (*collect)(void))
{
  if (!gbReg) {
    return 0;
  }
  gbCollect = collect;
  if (pthread_create(&gbExporter, NULL, gbExporterProc, NULL)) {
    LOG("mgmt", GB_LOG_ERROR, "metrics: starting the exporter failed[%s]",
        strerror(errno));
    return -1;
  }
  gbExporterRunning = true;
  return 0;
}


void
gbMetricsStop(void)
{
  struct timespec ts;

  if (!gbReg || !gbExporterRunning) {
    return;
  }
  pthread_mutex_lock(&gbStopLock);
  __atomic_store_n(&gbStopping, true, __ATOMIC_RELEASE);
  pthread_cond_signal(&gbStopCv);
  pthread_mutex_unlock(&gbStopLock);

  /*
   * A reading of the volumes may take seconds (a host that does not answer):
   * do not hold up the stop for it, the process exits anyway. It writes no
   * file any more.
   */
  clock_gettime(CLOCK_REALTIME, &ts);
  ts.tv_sec += 2;
  if (!pthread_timedjoin_np(gbExporter, NULL, &ts)) {
    gbExporterRunning = false;
  }

  /* stale numbers are worse than none */
  if (unlink(gbMetricsFile) && errno != ENOENT) {
    LOG("mgmt", GB_LOG_WARNING, "metrics: removing %s failed[%s]",
        gbMetricsFile, strerror(errno));
  }
}
