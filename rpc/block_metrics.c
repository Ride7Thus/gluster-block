/*
  Copyright (c) 2026 gluster-block contributors
  This file is part of gluster-block.

  This file is licensed to you under your choice of the GNU Lesser
  General Public License, version 3 or any later version (LGPLv3 or
  later), or the GNU General Public License, version 2 (GPLv2), in all
  cases as published by the Free Software Foundation.
*/

/*
 * BLOCK_HOST_METRICS: the metrics files of this host, as node_exporter
 * would publish them, for the blocks of one volume. The files:
 *
 *   tcmu-runner     'metrics_file' of /etc/tcmu/tcmu.conf
 *   gluster-blockd  GB_METRICS_FILE of this daemon
 *   lio             lio.prom of lio-stats.sh, next to the tcmu-runner file
 *
 * Every file starts a section "## SOURCE <name> <state> <age> <path>":
 * state ok, off (not configured), absent (configured, no file) or
 * unreadable, age in seconds or "-". Its lines follow, filtered: a sample
 * with a label device= or block= is kept for the blocks asked for, target=
 * for their targets (the gbid), volume= for the volume; samples without
 * those labels belong to the host and are kept. HELP and TYPE only for
 * families that keep samples.
 */

# ifndef _GNU_SOURCE
#  define _GNU_SOURCE
# endif

# include  <stdarg.h>
# include  <sys/stat.h>

# include  "block_common.h"


# define  GB_TCMU_CONF          "/etc/tcmu/tcmu.conf"
# define  GB_LIO_PROM           "lio.prom"
# define  GB_TEXTFILE_DIR_DEF   "/var/lib/node_exporter/textfile_collector"
# define  GB_METRICS_SRC_MAX    (4 * 1024 * 1024)   /* per file */


typedef struct gbMBuf {
  char   *p;
  size_t  len;
  size_t  cap;
} gbMBuf;


static int
gbMBufAdd(gbMBuf *b, const char *s, size_t n)
{
  if (b->len + n + 1 > b->cap) {
    size_t cap = b->cap ? b->cap : 16384;
    char *p;

    while (cap < b->len + n + 1) {
      cap *= 2;
    }
    if (!(p = realloc(b->p, cap))) {
      return -1;
    }
    b->p = p;
    b->cap = cap;
  }
  memcpy(b->p + b->len, s, n);
  b->len += n;
  b->p[b->len] = '\0';
  return 0;
}


static int
gbMBufPrintf(gbMBuf *b, const char *fmt, ...)
{
  char *s = NULL;
  va_list ap;
  int n, ret;

  va_start(ap, fmt);
  n = vasprintf(&s, fmt, ap);
  va_end(ap);
  if (n < 0) {
    return -1;
  }
  ret = gbMBufAdd(b, s, n);
  free(s);
  return ret;
}


/* 'metrics_file = "/x"' of tcmu.conf into @out, "" when not set */
static void
gbTcmuMetricsFile(char *out, size_t len)
{
  FILE *fp = fopen(GB_TCMU_CONF, "r");
  char line[1024];

  out[0] = '\0';
  if (!fp) {
    return;
  }
  while (fgets(line, sizeof(line), fp)) {
    char *k = line, *v, *e;

    while (isspace((unsigned char)*k)) {
      k++;
    }
    if (*k == '#' || strncmp(k, "metrics_file", 12)) {
      continue;
    }
    v = k + 12;
    while (isspace((unsigned char)*v)) {
      v++;
    }
    if (*v++ != '=') {
      continue;
    }
    while (isspace((unsigned char)*v) || *v == '"' || *v == '\'') {
      v++;
    }
    for (e = v; *e && *e != '"' && *e != '\'' && *e != '\n' && *e != '#' &&
         !isspace((unsigned char)*e); e++) {
      ;
    }
    *e = '\0';
    snprintf(out, len, "%s", v);
  }
  fclose(fp);
}


/* the value of label @name in a sample line into @buf, false if absent */
static bool
gbPromLabel(const char *line, const char *name, char *buf, size_t len)
{
  const char *open = strchr(line, '{');
  const char *p;
  size_t n = strlen(name);

  if (!open) {
    return false;
  }
  for (p = open + 1; *p && *p != '}';) {
    const char *key = p;
    size_t o = 0;

    while (*p && *p != '=' && *p != '}') {
      p++;
    }
    if (*p != '=' || p[1] != '"') {
      return false;
    }
    bool match = (size_t)(p - key) == n && !strncmp(key, name, n);
    p += 2;
    while (*p && *p != '"') {
      if (*p == '\\' && p[1]) {
        p++;
      }
      if (match && o + 1 < len) {
        buf[o++] = *p;
      }
      p++;
    }
    if (*p != '"') {
      return false;
    }
    p++;
    if (match) {
      buf[o] = '\0';
      return true;
    }
    if (*p == ',') {
      p++;
    }
  }
  return false;
}


typedef struct gbMBlock {
  char name[256];
  char gbid[UUID_BUF_SIZE];
} gbMBlock;


static bool
gbKeepSample(const char *line, const char *volume, gbMBlock *blocks,
             size_t n)
{
  char v[1024];
  size_t i;

  if (gbPromLabel(line, "device", v, sizeof(v)) ||
      gbPromLabel(line, "block", v, sizeof(v))) {
    char vol[256];

    /* gluster-blockd: the same block name may be on another volume */
    if (gbPromLabel(line, "volume", vol, sizeof(vol)) && strcmp(vol, volume)) {
      return false;
    }
    for (i = 0; i < n; i++) {
      if (!strcmp(v, blocks[i].name)) {
        return true;
      }
    }
    return false;
  }
  if (gbPromLabel(line, "target", v, sizeof(v))) {
    for (i = 0; i < n; i++) {
      if (blocks[i].gbid[0] && strstr(v, blocks[i].gbid)) {
        return true;
      }
    }
    return false;
  }
  if (gbPromLabel(line, "volume", v, sizeof(v))) {
    return !strcmp(v, volume);
  }
  return true;
}


/* the section of one file */
static int
gbMetricsSource(gbMBuf *out, const char *name, const char *path,
                const char *volume, gbMBlock *blocks, size_t n)
{
  struct stat st;
  FILE *fp;
  char *line = NULL;
  size_t cap = 0;
  ssize_t len;
  size_t total = 0;
  gbMBuf head = {0};      /* HELP and TYPE of the current family */
  char family[256] = "";
  bool kept = false;
  int ret = 0;


  if (!path || !path[0]) {
    return gbMBufPrintf(out, "## SOURCE %s off - -\n", name);
  }
  if (stat(path, &st)) {
    return gbMBufPrintf(out, "## SOURCE %s absent - %s\n", name, path);
  }
  fp = fopen(path, "r");
  if (!fp) {
    return gbMBufPrintf(out, "## SOURCE %s unreadable - %s\n", name, path);
  }
  if (gbMBufPrintf(out, "## SOURCE %s ok %lld %s\n", name,
                   (long long)(time(NULL) - st.st_mtime), path)) {
    fclose(fp);
    return -1;
  }

  while ((len = getline(&line, &cap, fp)) > 0 && ret == 0) {
    total += len;
    if (total > GB_METRICS_SRC_MAX) {
      break;
    }
    if (line[len - 1] != '\n') {
      continue;     /* a file cut off while it was written: not the rename way */
    }
    if (!strncmp(line, "# HELP ", 7) || !strncmp(line, "# TYPE ", 7)) {
      char f[256] = "";

      sscanf(line + 7, "%255s", f);
      if (strcmp(f, family)) {
        GB_STRCPYSTATIC(family, f);
        head.len = 0;
        kept = false;
      }
      if (!kept) {
        ret = gbMBufAdd(&head, line, len);
      }
      continue;
    }
    if (line[0] == '#' || line[0] == '\n') {
      continue;
    }
    if (!gbKeepSample(line, volume, blocks, n)) {
      continue;
    }
    if (!kept && head.len) {
      ret = gbMBufAdd(out, head.p, head.len);
      head.len = 0;
    }
    kept = true;
    if (!ret) {
      ret = gbMBufAdd(out, line, len);
    }
  }

  free(line);
  free(head.p);
  fclose(fp);
  return ret;
}


/* the sections of all files of this host for @blocks ("<name> <gbid>\n") */
int
blockHostMetricsRead(const char *volume, const char *blockList, char **out)
{
  gbMBuf b = {0};
  gbMBlock *blocks = NULL;
  size_t n = 0;
  char tcmu[PATH_MAX];
  char lio[PATH_MAX + 16];
  char dir[PATH_MAX];
  const char *own = getenv(GB_METRICS_FILE_ENV);
  char *list = NULL, *line, *save = NULL;
  char *slash;
  int ret = -1;


  if (blockList && GB_STRDUP(list, blockList) < 0) {
    return -1;
  }
  for (line = list ? strtok_r(list, "\n", &save) : NULL; line;
       line = strtok_r(NULL, "\n", &save)) {
    if (GB_REALLOC_N(blocks, n + 1) < 0) {
      goto out;
    }
    memset(&blocks[n], 0, sizeof(blocks[n]));
    if (sscanf(line, "%255s %37s", blocks[n].name, blocks[n].gbid) >= 1) {
      n++;
    }
  }

  gbTcmuMetricsFile(tcmu, sizeof(tcmu));

  /* lio-stats.sh writes next to the file of tcmu-runner */
  snprintf(dir, sizeof(dir), "%s", tcmu[0] ? tcmu : (own ? own : ""));
  slash = strrchr(dir, '/');
  if (slash) {
    *slash = '\0';
  } else {
    snprintf(dir, sizeof(dir), "%s", GB_TEXTFILE_DIR_DEF);
  }
  snprintf(lio, sizeof(lio), "%s/%s", dir, GB_LIO_PROM);

  if (gbMetricsSource(&b, "tcmu-runner", tcmu, volume, blocks, n) ||
      gbMetricsSource(&b, "gluster-blockd", own, volume, blocks, n) ||
      gbMetricsSource(&b, "lio", lio, volume, blocks, n)) {
    goto out;
  }

  *out = b.p;
  b.p = NULL;
  ret = 0;

 out:
  free(b.p);
  GB_FREE(blocks);
  GB_FREE(list);
  return ret;
}


static blockResponse *
block_host_metrics_1_svc_st(blockHostStatus *blk, struct svc_req *rqstp)
{
  blockResponse *reply = NULL;
  char *out = NULL;


  LOG("mgmt", GB_LOG_DEBUG, "host metrics request, volume=%s host=%s",
      blk->volume, blk->host);

  if (GB_ALLOC(reply) < 0) {
    return NULL;
  }
  if (blockHostMetricsRead(blk->volume, blk->blocks, &out)) {
    reply->exit = ENOMEM;
    GB_ASPRINTF(&reply->out, "host metrics: out of memory");
    return reply;
  }
  reply->exit = 0;
  reply->out = out;
  return reply;
}


bool_t
block_host_metrics_1_svc(blockHostStatus *blk, blockResponse *reply,
                         struct svc_req *rqstp)
{
  int ret;

  GB_RPC_CALL(host_metrics, blk, reply, rqstp, ret);
  return ret;
}
