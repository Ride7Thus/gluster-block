/*
  Copyright (c) 2016 Red Hat, Inc. <http://www.redhat.com>
  This file is part of gluster-block.

  This file is licensed to you under your choice of the GNU Lesser
  General Public License, version 3 or any later version (LGPLv3 or
  later), or the GNU General Public License, version 2 (GPLv2), in all
  cases as published by the Free Software Foundation.
*/


# include  "common.h"
# include  "block.h"
# include  "config.h"
# include  "gb-client.h"

# include <arpa/inet.h>
# include <strings.h>
# include <unistd.h>

# define  GB_CREATE_HELP_STR  "gluster-block create <volname/blockname> "      \
                                "[ha <count>] [auth <enable|disable>] "        \
                                "[prealloc <full|no>] [zerofill <yes|no>] [storage <filename>] "   \
                                "[ring-buffer <size-in-MB-units>] "            \
                                "[block-size <size-in-Byte-units>] "           \
                                "[io-timeout <N-in-Second>] "                  \
                                "<HOST1[,HOST2,...]> [size] [--json*]"
# define  GB_DELETE_HELP_STR  "gluster-block delete <volname/blockname> "      \
                                "[unlink-storage <yes|no>] [force] [--json*]"
# define  GB_RELOAD_HELP_STR  "gluster-block reload <volname/blockname> " \
                              "[force] [--json*]"
# define  GB_MODIFY_HELP_STR  "gluster-block modify <volname/blockname> "      \
                                "[auth <enable|disable>] [size <size> "       \
                                "[force]] [prio-path <host> [force]] [--json*]"
# define  GB_REPLACE_HELP_STR "gluster-block replace <volname/blockname> "     \
                                "<old-node> <new-node> [force] [--json*]"
# define  GB_GENCONF_HELP_STR "gluster-block genconfig <volname[,volume2,volume3,...]> "\
                              "enable-tpg <host> [--json*]"
# define  GB_INFO_HELP_STR    "gluster-block info <volname/blockname> [--json*]"
# define  GB_LIST_HELP_STR    "gluster-block list <volname> [--json*]"
# define  GB_STATUS_HELP_STR  "gluster-block status <volname> [<operation-id>] [--json*]"
# define  GB_HOSTS_HELP_STR   "gluster-block hosts <volname> [<host>] [--json*]\n" \
                              "gluster-block hosts <volname> [<host>] metrics [--json*]\n" \
                              "gluster-block hosts <volname> rebalance [dry-run] [--json*]\n" \
                              "gluster-block hosts <volname> <host> maintenance start [force] [--json*]\n" \
                              "gluster-block hosts <volname> <host> maintenance stop [force] [rebalance] [--json*]"
# define  GB_VOLUMES_HELP_STR "gluster-block volumes [--json*]"
# define  GB_VERSION_HELP_STR "gluster-block version [<volname>] [--json*]"

# define  GB_CLI_WAIT_POLL_SEC  2


# define  GB_ARGCHECK_OR_RETURN(argcount, count, cmd, helpstr)        \
          do {                                                        \
            if (argcount != count) {                                  \
              MSG(stderr, "Inadequate arguments for %s:\n%s", cmd, helpstr); \
              return -1;                                              \
            }                                                         \
          } while(0)

extern const char *argp_program_version;

struct timeval TIMEOUT;           /* cli process to daemon cli thread timeout */
static size_t cliOptTimeout;
static bool cliOptWait;           /* wait for background operations to finish */
static bool cliOptYes;            /* answer yes to confirmations */

gbProcessCtx gbCtx = GB_CLI_MODE; /* set process mode */

typedef enum clioperations {
  CREATE_CLI = 1,
  LIST_CLI   = 2,
  INFO_CLI   = 3,
  DELETE_CLI = 4,
  MODIFY_CLI = 5,
  MODIFY_SIZE_CLI = 6,
  REPLACE_CLI = 7,
  GENCONF_CLI = 8,
  RELOAD_CLI = 9,
  STATUS_CLI = 10,
  HOSTS_CLI = 11,
  MODIFY_PRIO_CLI = 12,
  REBALANCE_CLI = 13,
  HOST_MAINT_CLI = 14,
  VERSION_CLI = 15,
  VOLUMES_CLI = 16,
  DELETE_ASYNC_CLI = 17,
  HOST_METRICS_CLI = 18
} clioperations;


gbConfig *
glusterBlockCLILoadConfig(void)
{
  gbConfig *cfg = NULL;

  if (GB_ALLOC(cfg) < 0) {
    LOG("cli", GB_LOG_ERROR,
        "Alloc GB config failed for configPath: %s!", GB_DEF_CONFIGPATH);
    return NULL;
  }

  if (GB_STRDUP(cfg->configPath, GB_DEF_CONFIGPATH) < 0) {
    LOG("cli", GB_LOG_ERROR,
        "failed to copy configPath: %s", GB_DEF_CONFIGPATH);
    goto freeConfig;
  }

  if (glusterBlockLoadConfig(cfg, false)) {
    LOG("cli", GB_LOG_ERROR,
        "Loading GB config failed for configPath: %s!", GB_DEF_CONFIGPATH);
    goto freeConfigPath;
  }

  return cfg;

 freeConfigPath:
  GB_FREE(cfg->configPath);
 freeConfig:
  GB_FREE(cfg);

  return NULL;
}


/*
 * The daemon asks to confirm a risky request (exit GB_CONFIRM_REQUIRED).
 * Ask on a terminal, refuse otherwise.
 */
static bool
glusterBlockCliConfirm(const char *out, int json)
{
  char answer[16] = {0, };
  char *msg = NULL;
  char *end;

  if (json || !isatty(STDIN_FILENO)) {
    return false;
  }

  /* drop the trailing RESULT:FAIL of the error response */
  if (out && (msg = strdup(out)) && (end = strstr(msg, "\nRESULT:FAIL"))) {
    *end = '\0';
  }
  MSG(stderr, "%s", msg ? msg : (out ? out : ""));
  free(msg);

  fprintf(stderr, "Do you want to continue anyway? (y/N): ");
  fflush(stderr);
  if (!fgets(answer, sizeof(answer), stdin)) {
    return false;
  }
  return !strcasecmp(answer, "y\n") || !strcasecmp(answer, "yes\n");
}


static int
glusterBlockCliRPC_1(void *cobj, clioperations opt)
{
  CLIENT *clnt = NULL;
  gbClient gbc = {NULL, RPC_ANYSOCK};
  int ret = -1;
  blockCreateCli *create_obj;
  blockDeleteCli *delete_obj;
  blockReloadCli *reload_obj;
  blockInfoCli *info_obj;
  blockListCli *list_obj;
  blockModifyCli *modify_obj;
  blockModifySizeCli *modify_size_obj;
  blockReplaceCli *replace_obj;
  blockGenConfigCli *genconfig_obj;
  blockStatusCli *status_obj;
  blockHostsCli *hosts_obj;
  blockModifyPrioCli *modify_prio_obj;
  blockRebalanceCli *rebalance_obj;
  blockHostMaintCli *host_maint_obj;
  blockVersionCli *version_obj;
  blockVolumesCli *volumes_obj;
  blockStatusCli wait_obj = {{0},};
  blockResponse reply = {0,};
  blockResponse wait_reply;
  enum clnt_stat wait_stat;
  const char *confirmHint = NULL;     /* command to repeat with --yes */
  char          errMsg[2048] = {0};
  gbConfig *conf = NULL;
  char *cli_timeout;


  if (gbClientConnect(&gbc, GB_UNIX_ADDRESS, 0, errMsg, sizeof(errMsg),
                      NULL)) {
    goto out;
  }
  clnt = gbc.clnt;

  conf = glusterBlockCLILoadConfig();
  if (!conf) {
      LOG("cli", GB_LOG_ERROR, "glusterBlockCLILoadConfig() failed");
      goto out;
  }

  /* follow precedence */
  if (conf->GB_CLI_TIMEOUT) {
    TIMEOUT.tv_sec = conf->GB_CLI_TIMEOUT;
  } else if (cliOptTimeout) {
    TIMEOUT.tv_sec = cliOptTimeout;
  } else if ((cli_timeout = getenv("GB_CLI_TIMEOUT"))) {
    sscanf(cli_timeout, "%lu", &TIMEOUT.tv_sec);
  } else {
    TIMEOUT.tv_sec = CLI_TIMEOUT_DEF;
  }
  LOG("cli", GB_LOG_DEBUG, "cli timeout now is %lu", TIMEOUT.tv_sec);

  switch(opt) {
  case CREATE_CLI:
    create_obj = cobj;
    if (cliOptYes) {
      create_obj->thin_confirmed = true;
    }
 create_again:
    if (block_create_cli_1(create_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR,
          "%s block %s create on volume %s with hosts %s failed",
          clnt_sperror(clnt, "block_create_cli_1"), create_obj->block_name,
          create_obj->volume, create_obj->block_hosts);
      goto out;
    }
    if (reply.exit == GB_CONFIRM_REQUIRED && !create_obj->thin_confirmed) {
      if (glusterBlockCliConfirm(reply.out, create_obj->json_resp)) {
        LOG("cli", GB_LOG_INFO, "user confirmed thin block %s/%s on a "
            "dispersed volume", create_obj->volume, create_obj->block_name);
        clnt_freeres(clnt, (xdrproc_t)xdr_blockResponse, (char *)&reply);
        memset(&reply, 0, sizeof(reply));
        create_obj->thin_confirmed = true;
        goto create_again;
      }
      if (!create_obj->json_resp && isatty(STDIN_FILENO)) {
        /* the user said no, the warning was already shown */
        clnt_freeres(clnt, (xdrproc_t)xdr_blockResponse, (char *)&reply);
        memset(&reply, 0, sizeof(reply));
        snprintf(errMsg, sizeof(errMsg), "create of %s/%s cancelled",
                 create_obj->volume, create_obj->block_name);
        ret = GB_CONFIRM_REQUIRED;
        goto out;
      }
      confirmHint = "create ...";
    }
    break;
  case DELETE_CLI:
    delete_obj = cobj;
    if (block_delete_cli_1(delete_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s block %s delete on volume %s failed",
          clnt_sperror(clnt, "block_delete_cli_1"),
          delete_obj->block_name, delete_obj->volume);
      goto out;
    }
    break;
  case DELETE_ASYNC_CLI:
    delete_obj = cobj;
    if (block_delete_async_cli_1(delete_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s block %s delete on volume %s failed",
          clnt_sperror(clnt, "block_delete_async_cli_1"),
          delete_obj->block_name, delete_obj->volume);
      snprintf(errMsg, sizeof(errMsg), "%s",
               clnt_sperror(clnt, "gluster-blockd does not delete in "
                            "background (older than this cli?)"));
      goto out;
    }
    break;
  case RELOAD_CLI:
    reload_obj = cobj;
    if (block_reload_cli_1(reload_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s block %s reload on volume %s failed",
          clnt_sperror(clnt, "block_reload_cli_1"),
          reload_obj->block_name, reload_obj->volume);
      goto out;
    }
    break;
  case INFO_CLI:
    info_obj = cobj;
    if (block_info_cli_1(info_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s block %s info on volume %s failed",
          clnt_sperror(clnt, "block_info_cli_1"),
          info_obj->block_name, info_obj->volume);
      goto out;
    }
    break;
  case LIST_CLI:
    list_obj = cobj;
    if (block_list_cli_1(list_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s block list on volume %s failed",
          clnt_sperror(clnt, "block_list_cli_1"), list_obj->volume);
      goto out;
    }
    break;
  case MODIFY_CLI:
    modify_obj = cobj;
    if (block_modify_cli_1(modify_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s block modify auth on volume %s failed",
          clnt_sperror(clnt, "block_modify_cli_1"), modify_obj->volume);
      goto out;
    }
    break;
  case MODIFY_SIZE_CLI:
    modify_size_obj = cobj;
    if (block_modify_size_cli_1(modify_size_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s block modify size on volume %s failed",
          clnt_sperror(clnt, "block_modify_size_cli_1"), modify_size_obj->volume);
      goto out;
    }
    break;
  case REPLACE_CLI:
    replace_obj = cobj;
    if (block_replace_cli_1(replace_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s block %s replace on volume %s failed",
          clnt_sperror(clnt, "block_replace_cli_1"), replace_obj->block_name,
          replace_obj->volume);
      goto out;
    }
    break;
  case GENCONF_CLI:
    genconfig_obj = cobj;
    if (block_gen_config_cli_1(genconfig_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s genconfig on volume %s failed",
          clnt_sperror(clnt, "block_gen_config_cli_1"), genconfig_obj->volume);
      goto out;
    }
    break;
  case STATUS_CLI:
    status_obj = cobj;
    if (block_status_cli_1(status_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s status on volume %s failed",
          clnt_sperror(clnt, "block_status_cli_1"), status_obj->volume);
      goto out;
    }
    break;
  case MODIFY_PRIO_CLI:
    modify_prio_obj = cobj;
    if (block_modify_prio_cli_1(modify_prio_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s block %s prio path on volume %s failed",
          clnt_sperror(clnt, "block_modify_prio_cli_1"),
          modify_prio_obj->block_name, modify_prio_obj->volume);
      goto out;
    }
    break;
  case REBALANCE_CLI:
    rebalance_obj = cobj;
    if (block_rebalance_cli_1(rebalance_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s rebalance on volume %s failed",
          clnt_sperror(clnt, "block_rebalance_cli_1"), rebalance_obj->volume);
      goto out;
    }
    break;
  case HOST_MAINT_CLI:
    host_maint_obj = cobj;
    if (cliOptYes) {
      host_maint_obj->confirmed = true;
    }
 maint_again:
    if (block_host_maint_cli_1(host_maint_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s maintenance of host %s on volume %s failed",
          clnt_sperror(clnt, "block_host_maint_cli_1"), host_maint_obj->host,
          host_maint_obj->volume);
      goto out;
    }
    /* force: the daemon tells what it would skip, ask before going on */
    if (reply.exit == GB_CONFIRM_REQUIRED && !host_maint_obj->confirmed) {
      if (glusterBlockCliConfirm(reply.out, host_maint_obj->json_resp)) {
        LOG("cli", GB_LOG_INFO, "user confirmed forced maintenance of host "
            "%s on volume %s", host_maint_obj->host, host_maint_obj->volume);
        clnt_freeres(clnt, (xdrproc_t)xdr_blockResponse, (char *)&reply);
        memset(&reply, 0, sizeof(reply));
        host_maint_obj->confirmed = true;
        goto maint_again;
      }
      if (!host_maint_obj->json_resp && isatty(STDIN_FILENO)) {
        clnt_freeres(clnt, (xdrproc_t)xdr_blockResponse, (char *)&reply);
        memset(&reply, 0, sizeof(reply));
        snprintf(errMsg, sizeof(errMsg), "maintenance of %s on volume %s "
                 "cancelled", host_maint_obj->host, host_maint_obj->volume);
        ret = GB_CONFIRM_REQUIRED;
        goto out;
      }
      confirmHint = "hosts ... maintenance start force";
    }
    break;
  case HOSTS_CLI:
    hosts_obj = cobj;
    if (block_hosts_cli_1(hosts_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s hosts on volume %s failed",
          clnt_sperror(clnt, "block_hosts_cli_1"), hosts_obj->volume);
      goto out;
    }
    break;
  case HOST_METRICS_CLI:
    hosts_obj = cobj;
    if (block_host_metrics_cli_1(hosts_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s host metrics on volume %s failed",
          clnt_sperror(clnt, "block_host_metrics_cli_1"), hosts_obj->volume);
      snprintf(errMsg, sizeof(errMsg), "%s",
               clnt_sperror(clnt, "gluster-blockd does not answer the "
                            "metrics request (older than this cli?)"));
      goto out;
    }
    break;
  case VERSION_CLI:
    version_obj = cobj;
    if (block_version_cli_1(version_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s version failed",
          clnt_sperror(clnt, "block_version_cli_1"));
      snprintf(errMsg, sizeof(errMsg), "%s",
               clnt_sperror(clnt, "gluster-blockd does not answer the "
                            "version request (older than this cli?)"));
      goto out;
    }
    break;
  case VOLUMES_CLI:
    volumes_obj = cobj;
    if (block_volumes_cli_1(volumes_obj, &reply, clnt) != RPC_SUCCESS) {
      LOG("cli", GB_LOG_ERROR, "%s volumes failed",
          clnt_sperror(clnt, "block_volumes_cli_1"));
      snprintf(errMsg, sizeof(errMsg), "%s",
               clnt_sperror(clnt, "gluster-blockd does not answer the "
                            "volumes request (older than this cli?)"));
      goto out;
    }
    break;
  }

  /*
   * The daemon finishes create and resize in background and returns the
   * operation id in xdata. With --wait poll it until the operation is done
   * and print its final result, like the synchronous commands did.
   */
  if (cliOptWait && !reply.exit && reply.xdata.xdata_len &&
      (opt == CREATE_CLI || opt == MODIFY_SIZE_CLI || opt == REBALANCE_CLI ||
       opt == HOST_MAINT_CLI || opt == DELETE_ASYNC_CLI)) {
    GB_STRCPYSTATIC(wait_obj.volume, opt == CREATE_CLI ?
                    ((blockCreateCli *)cobj)->volume :
                    opt == REBALANCE_CLI ?
                    ((blockRebalanceCli *)cobj)->volume :
                    opt == HOST_MAINT_CLI ?
                    ((blockHostMaintCli *)cobj)->volume :
                    opt == DELETE_ASYNC_CLI ?
                    ((blockDeleteCli *)cobj)->volume :
                    ((blockModifySizeCli *)cobj)->volume);
    snprintf(wait_obj.op_id, sizeof(wait_obj.op_id), "%.*s",
             (int)reply.xdata.xdata_len, reply.xdata.xdata_val);

    while (1) {
      sleep(GB_CLI_WAIT_POLL_SEC);
      memset(&wait_reply, 0, sizeof(wait_reply));
      wait_stat = block_status_cli_1(&wait_obj, &wait_reply, clnt);
      if (wait_stat != RPC_SUCCESS) {
        LOG("cli", GB_LOG_ERROR, "%s waiting for operation %s failed",
            clnt_sperror(clnt, "block_status_cli_1"), wait_obj.op_id);
        snprintf(errMsg, sizeof(errMsg), "Lost connection to gluster-block "
                 "daemon while waiting for operation %s.\nhint: run "
                 "'gluster-block status %s' to check it", wait_obj.op_id,
                 wait_obj.volume);
        clnt_freeres(clnt, (xdrproc_t)xdr_blockResponse, (char *)&reply);
        memset(&reply, 0, sizeof(reply));
        goto out;
      }
      if (wait_reply.exit == EINPROGRESS) {
        clnt_freeres(clnt, (xdrproc_t)xdr_blockResponse, (char *)&wait_reply);
        continue;
      }
      clnt_freeres(clnt, (xdrproc_t)xdr_blockResponse, (char *)&reply);
      reply = wait_reply;
      break;
    }
  }

 out:
  if (reply.out) {
    ret = reply.exit;
    if (!ret) {
      MSG(stdout, "%s", reply.out);
    } else {
      MSG(stderr, "%s", reply.out);
    }
  } else if (errMsg[0]) {
    LOG("cli", GB_LOG_ERROR, "%s", errMsg);
    MSG(stderr, "%s", errMsg);
  } else {
    MSG(stderr, "Did not receive any response from gluster-block daemon."
        " Please check log files to find the reason");
    ret = -1;
  }

  if (confirmHint) {
    MSG(stderr, "hint: run 'gluster-block --yes %s' to go on anyway",
        confirmHint);
  }

  if (clnt) {
    if (reply.out && !clnt_freeres(clnt, (xdrproc_t)xdr_blockResponse,
                                   (char *)&reply)) {
      LOG("cli", GB_LOG_ERROR, "%s",
          clnt_sperror(clnt, "clnt_freeres failed"));
    }
  }
  gbClientClose(&gbc);

  if (conf) {
    GB_FREE(conf->configPath);
    GB_FREE(conf);
  }

  return ret;
}


static void
glusterBlockHelp(void)
{
  MSG(stdout,
      PACKAGE_NAME" ("PACKAGE_VERSION")\n"
      "usage:\n"
      "  gluster-block [timeout <seconds>] [--wait] [--yes] <command> <volname[/blockname]> [<args>] [--json*]\n"
      "\n"
      "  create, delete and modify size return as soon as the request is\n"
      "  accepted (RESULT: IN-PROGRESS) and finish in background, use 'status'\n"
      "  to track them. With --wait (or GB_CLI_WAIT=yes) the cli waits for the\n"
      "  result instead.\n"
      "\n"
      "commands:\n"
      "  create  <volname/blockname> [ha <count>]\n"
      "                              [auth <enable|disable>]\n"
      "                              [prealloc <full|no>]\n"
      "                              [zerofill <yes|no>]\n"
      "                              [storage <filename>]\n"
      "                              [ring-buffer <size-in-MB-units>]\n"
      "                              [block-size <size-in-Byte-units>]\n"
      "                              [io-timeout <N-in-Second>]\n"
      "                              <host1[,host2,...]> [size]\n"
      "        create block device [defaults: ha 1, auth disable, prealloc full, zerofill no,\n"
      "                             size in bytes,\n"
      "                             ring-buffer and block-size default size dependends on kernel,\n"
      "                             io-timeout 43s]\n"
      "\n"
      "  list    <volname>\n"
      "        list available block devices.\n"
      "\n"
      "  status  <volname> [<operation-id>]\n"
      "        current or last long running operation on the volume, or the\n"
      "        result of the given operation (exit 115 while it runs).\n"
      "\n"
      "  hosts   <volname> [<host>]\n"
      "        state of the hosts that export the block devices of the volume:\n"
      "        gluster-blockd, tcmu-runner, loaded blocks, enabled TPGs and\n"
      "        prio paths; with <host> the state of each block on that host.\n"
      "\n"
      "  hosts   <volname> [<host>] metrics\n"
      "        the metrics files of the hosts (tcmu-runner, gluster-blockd,\n"
      "        LIO) for the blocks of the volume, as Prometheus would read\n"
      "        them; with --json* the samples parsed. A host with an older\n"
      "        gluster-blockd is reported as old-version.\n"
      "\n"
      "  hosts   <volname> rebalance [dry-run]\n"
      "        spread the prio paths of the volume evenly over the hosts that\n"
      "        answer, moving them off hosts that do not first. Runs in\n"
      "        background, dry-run only shows the moves.\n"
      "\n"
      "  hosts   <volname> <host> maintenance start [force]\n"
      "        take the host out of service for the volume: move its prio\n"
      "        paths away, disable its TPGs. Refused when a block would lose\n"
      "        its last working path or the host does not answer, unless\n"
      "        force. Runs in background.\n"
      "\n"
      "  hosts   <volname> <host> maintenance stop [force] [rebalance]\n"
      "        bring the host back: sync its ALUA groups, enable its TPGs;\n"
      "        rebalance spreads the prio paths again, force skips the\n"
      "        tcmu-runner check. Runs in background.\n"
      "\n"
      "  volumes\n"
      "        gluster volumes of the cluster: type, status, size, free space,\n"
      "        bricks and the number of block devices of the volumes that\n"
      "        host them.\n"
      "\n"
      "  version [<volname>]\n"
      "        alone the version of the cli; with --json* or a volume the\n"
      "        version, cli RPC revision and capabilities of gluster-blockd,\n"
      "        with a volume also of every host of the volume and the\n"
      "        capabilities all hosts that answer share.\n"
      "\n"
      "  info    <volname/blockname>\n"
      "        details about block device.\n"
      "\n"
      "  delete  <volname/blockname> [unlink-storage <yes|no>] [force]\n"
      "        delete block device.\n"
      "\n"
      "  modify  <volname/blockname> [auth <enable|disable>] [size <size> [force]]\n"
      "                              [prio-path <host> [force]]\n"
      "        modify block device. prio-path moves the active/optimized path\n"
      "        to <host> on all hosts of the block, force skips hosts that do\n"
      "        not answer.\n"
      "\n"
      "  replace <volname/blockname> <old-node> <new-node> [force]\n"
      "        replace operations.\n"
      "\n"
      "  reload <volname/blockname> [force]\n"
      "        reload a block device.\n"
      "\n"
      "  genconfig <volname[,volume2,volume3,...]> enable-tpg <host>\n"
      "        generate the block volumes target configuration.\n"
      "\n"
      "  help\n"
      "        show this message and exit.\n"
      "\n"
      "common cli options: (fixed formats)\n"
      "  timeout <seconds>\n"
      "        it is the time in seconds that cli can wait for daemon to respond.\n"
      "        [default: timeout 300]\n"
      "  --wait\n"
      "        wait until a background create, delete, modify size, rebalance\n"
      "        or maintenance finishes and print its result.\n"
      "        [default: return RESULT: IN-PROGRESS at once]\n"
      "  --yes\n"
      "        do not ask for confirmation, e.g. 'prealloc no' on a dispersed\n"
      "        volume.\n"
      "  --json*\n"
      "        used to request the output result in json format [default: plain text]\n"
      "        supported JSON formats: --json|--json-plain|--json-spaced|--json-pretty\n"
      );
}

static bool
glusterBlockIsNameAcceptable(char *name)
{
  int i = 0;


  if (!name || strlen(name) >= 255) {
    return FALSE;
  }
  for (i = 0; i < strlen(name); i++) {
    if (!isalnum(name[i]) && (name[i] != '_') && (name[i] != '-'))
      return FALSE;
  }
  return TRUE;
}

static bool
glusterBlockIsVolListAcceptable(char *name)
{
  char *tok, *tmp;
  char delim[2] = {'\0', };


  if (!name || GB_STRDUP(tmp, name) < 0) {
    return FALSE;
  }

  delim[0] = GB_DELIMITER;
  tok = strtok(tmp, delim);
  while (tok != NULL) {
    if (!glusterBlockIsNameAcceptable(tok)) {
      GB_FREE(tmp);
      return FALSE;
    }
    tok = strtok(NULL, delim);
  }

  GB_FREE(tmp);
  return TRUE;
}

static bool
glusterBlockIsAddrAcceptable(char *addr)
{
  int i = 0;
  struct in_addr buf;
  struct in6_addr buf6;


  if (!addr || strlen(addr) == 0 || strlen(addr) > 255) {
    return FALSE;
  }

  for (i = 0; i < strlen(addr); i++) {
    if (!isdigit(addr[i]) && (addr[i] != '.'))
      return FALSE;
  }

  if ((inet_pton(AF_INET, addr, &buf) != 1) &&
      (inet_pton(AF_INET6, addr, &buf6) != 1)) {
    return FALSE;
  }

  return TRUE;
}

/* Checks if the block servers passed at commandline are ip's and match HA count
 * ret > 0 -> ip's and HA requested is mismatching
 * ret = 0 -> address list is acceptable
 * ret < 0 -> hostname is passed or unknown delimers
 */
static int
glusterBlockIsAddrListAcceptable(size_t count, char *addr_list)
{
  char *tok, *tmp;
  char delim[2] = {'\0', };
  unsigned int ncommas = 0;


  if (!addr_list || strlen(addr_list) == 0 || GB_STRDUP(tmp, addr_list) < 0) {
    return -1;
  }

  delim[0] = GB_DELIMITER;
  tok = strtok(tmp, delim);
  while (tok != NULL) {
    if (!glusterBlockIsAddrAcceptable(tok)) {
      GB_FREE(tmp);
      return -1;
    }
    tok = strtok(NULL, delim);
    ncommas++;
  }
  GB_FREE(tmp);

  if (ncommas != count) {
    return ncommas;  /* number of ip's */
  }

  return 0;
}

static int
glusterBlockParseVolumeBlock(char *volumeblock, char *volume, char *block,
                             size_t vol_len, size_t block_len,
                             char *helpstr, char *op)
{
  int ret = -1;
  char *sep = NULL;
  char *tmp = NULL;


  if (GB_STRDUP(tmp, volumeblock) < 0) {
    goto out;
  }
  /* part before '/' is the volume name */
  sep = strchr(tmp, '/');
  if (!sep) {
    MSG(stderr, "argument '<volname/blockname>'(%s) is incorrect",
        volumeblock);
    MSG(stderr, "%s", helpstr);
    LOG("cli", GB_LOG_ERROR, "%s failed while parsing <volname/blockname>", op);
    goto out;
  }
  *sep = '\0';

  if (!glusterBlockIsNameAcceptable(tmp)) {
    MSG(stderr, "volume name(%s) should contain only aplhanumeric,'-', '_' characters "
        "and should be less than 255 characters long", volume);
    goto out;
  }
  /* part after / is blockname */
  if (!glusterBlockIsNameAcceptable(sep+1)) {
    MSG(stderr, "block name(%s) should contain only aplhanumeric,'-', '_' characters "
        "and should be less than 255 characters long", block);
    goto out;
  }
  GB_STRCPY(volume, tmp, vol_len);
  GB_STRCPY(block, sep+1, block_len);
  ret = 0;

 out:
  GB_FREE(tmp);
  return ret;
}

void
getCommandString(char **cmd, int argcount, char **options)
{
  int total_length = 0;
  int i;

  for(i = 1; i < argcount; i++){
    total_length = total_length + strlen(options[i])+1;
  }

  if (GB_ALLOC_N(*cmd, (total_length + 1))) {
    LOG("cmdlog", GB_LOG_ERROR, "Could not allocate memory for command string");
    return;
  }
  for (i = 1; i < argcount; i++) {
    strcat(*cmd, options[i]);
    strcat(*cmd, " ");
  }
}

static int
glusterBlockModify(int argcount, char **options, int json)
{
  size_t optind = 1;
  blockModifyCli mobj = {{0}, };
  blockModifySizeCli msobj = {{0}, };
  blockModifyPrioCli mpobj = {{0}, };
  char volume[255] = {0};
  char block[255] = {0};
  ssize_t sparse_ret;
  int ret = -1;


  if (argcount < 4 || argcount > 5) {
    MSG(stderr, "Inadequate arguments for modify:\n%s", GB_MODIFY_HELP_STR);
    return -1;
  }

  if (glusterBlockParseVolumeBlock(options[optind++], volume, block,
                                   sizeof(volume), sizeof(block),
                                   GB_MODIFY_HELP_STR, "modify")) {
    goto out;
  }

  /* if auth given then collect status which is next by 'auth' arg */
  if (!strcmp(options[optind], "auth")) {
    optind++;
    ret = convertStringToTrillianParse(options[optind++]);
    if(ret >= 0) {
      mobj.auth_mode = ret;
    } else {
      MSG(stderr, "'auth' option is incorrect");
      MSG(stderr, GB_MODIFY_HELP_STR);
      LOG("cli", GB_LOG_ERROR, "Modify failed while parsing argument "
                               "to auth  for <%s/%s>", volume, block);
      goto out;
    }

    if ((argcount - optind)) {
      MSG(stderr, "unknown/unsupported option '%s' for modify auth:\n%s",
          options[optind], GB_MODIFY_HELP_STR);
      ret = -1;
      goto out;
    }

    GB_STRCPYSTATIC(mobj.volume, volume);
    GB_STRCPYSTATIC(mobj.block_name, block);
    mobj.json_resp = json;
    getCommandString(&mobj.cmd, argcount, options);

    ret = glusterBlockCliRPC_1(&mobj, MODIFY_CLI);
    if (ret) {
      LOG("cli", GB_LOG_ERROR,
          "failed modifying auth of block %s on volume %s", block, volume);
    }
  } else if (!strcmp(options[optind], "size")) {
    optind++;
    sparse_ret = glusterBlockParseSize("cli", options[optind++], 0);
    if (sparse_ret < 0) {
      MSG(stderr, "'<size>' is incorrect");
      MSG(stderr, GB_MODIFY_HELP_STR);
      LOG("cli", GB_LOG_ERROR, "Modify failed while parsing size for block <%s/%s>",
          volume, block);
      goto out;
    }

    if ((argcount - optind) && !strcmp(options[optind], "force")) {
      optind++;
      msobj.force = true;
    }

    if ((argcount - optind)) {
      MSG(stderr, "unknown option '%s' for modify size:\n%s",
          options[optind], GB_MODIFY_HELP_STR);
      ret = -1;
      goto out;
    }

    GB_STRCPYSTATIC(msobj.volume, volume);
    GB_STRCPYSTATIC(msobj.block_name, block);
    msobj.size = sparse_ret;  /* size is unsigned long long */
    msobj.json_resp = json;
    msobj.async = true;
    getCommandString(&msobj.cmd, argcount, options);

    ret = glusterBlockCliRPC_1(&msobj, MODIFY_SIZE_CLI);
    if (ret) {
      LOG("cli", GB_LOG_ERROR,
          "failed modifying size of block %s on volume %s",
          msobj.block_name, msobj.volume);
    }
  } else if (!strcmp(options[optind], "prio-path")) {
    optind++;
    if (strlen(options[optind]) >= sizeof(mpobj.prio_path)) {
      MSG(stderr, "host name '%s' is too long", options[optind]);
      ret = -1;
      goto out;
    }
    GB_STRCPYSTATIC(mpobj.prio_path, options[optind++]);

    if ((argcount - optind) && !strcmp(options[optind], "force")) {
      optind++;
      mpobj.force = true;
    }

    if ((argcount - optind)) {
      MSG(stderr, "unknown option '%s' for modify prio-path:\n%s",
          options[optind], GB_MODIFY_HELP_STR);
      ret = -1;
      goto out;
    }

    GB_STRCPYSTATIC(mpobj.volume, volume);
    GB_STRCPYSTATIC(mpobj.block_name, block);
    mpobj.json_resp = json;
    getCommandString(&mpobj.cmd, argcount, options);

    ret = glusterBlockCliRPC_1(&mpobj, MODIFY_PRIO_CLI);
    if (ret) {
      LOG("cli", GB_LOG_ERROR,
          "failed moving the prio path of block %s on volume %s",
          mpobj.block_name, mpobj.volume);
    }
  } else {
    MSG(stderr, "unknown option '%s' for modify:\n%s",
        options[optind], GB_MODIFY_HELP_STR);
    ret = -1;
  }

 out:
  GB_FREE(mpobj.cmd);
  GB_FREE(msobj.cmd);
  GB_FREE(mobj.cmd);

  return ret;
}

static int
glusterBlockCreate(int argcount, char **options, int json)
{
  size_t optind = 1;
  int ret = -1;
  ssize_t sparse_ret;
  blockCreateCli cobj = {{0}, };
  bool TAKE_SIZE=true;
  bool PREALLOC_OPT=false;
  bool ZEROFILL_OPT=false;


  if (argcount <= optind) {
    MSG(stderr, "Inadequate arguments for create:\n%s", GB_CREATE_HELP_STR);
    return -1;
  }
  /* set defaults */
  cobj.json_resp = json;
  cobj.mpath = 1;
  cobj.prealloc = 1;
  cobj.zerofill = 0;  /* default to false (no zero-fill) */

  if (glusterBlockParseVolumeBlock(options[optind++], cobj.volume, cobj.block_name,
                                    sizeof(cobj.volume), sizeof(cobj.block_name),
                                    GB_CREATE_HELP_STR, "create")) {
    goto out;
  }

  while (argcount - optind > 2) {
    switch (glusterBlockCLICreateOptEnumParse(options[optind++])) {
    case GB_CLI_CREATE_HA:
      if (isNumber(options[optind])) {
        sscanf(options[optind++], "%u", &cobj.mpath);
        if (!cobj.mpath) {
          MSG(stderr, "'ha' cannot be zero.");
          MSG(stderr, GB_CREATE_HELP_STR);
          LOG("cli", GB_LOG_ERROR, "failed parsing ha as 0 for block <%s/%s>",
              cobj.volume, cobj.block_name);
          goto out;
        }
      } else {
        MSG(stderr, "'ha' option is incorrect");
        MSG(stderr, GB_CREATE_HELP_STR);
        LOG("cli", GB_LOG_ERROR, "failed while parsing ha for block <%s/%s>",
            cobj.volume, cobj.block_name);
        goto out;
      }
      break;
    case GB_CLI_CREATE_AUTH:
      ret = convertStringToTrillianParse(options[optind++]);
      if(ret >= 0) {
        cobj.auth_mode = ret;
      } else {
        MSG(stderr, "'auth' option is incorrect");
        MSG(stderr, GB_CREATE_HELP_STR);
        LOG("cli", GB_LOG_ERROR, "Create failed while parsing argument "
                                 "to auth  for <%s/%s>",
                                 cobj.volume, cobj.block_name);
        goto out;
      }
      break;
    case GB_CLI_CREATE_PREALLOC:
      ret = convertStringToTrillianParse(options[optind++]);
      if(ret >= 0) {
        cobj.prealloc = ret;
        PREALLOC_OPT=true;
      } else {
        MSG(stderr, "'prealloc' option is incorrect");
        MSG(stderr, GB_CREATE_HELP_STR);
        LOG("cli", GB_LOG_ERROR, "Create failed while parsing argument "
                                 "to prealloc  for <%s/%s>",
                                 cobj.volume, cobj.block_name);
        goto out;
      }
      break;
    case GB_CLI_CREATE_ZEROFILL:
      ret = convertStringToTrillianParse(options[optind++]);
      if(ret >= 0) {
        cobj.zerofill = ret;
        ZEROFILL_OPT=true;
      } else {
        MSG(stderr, "'zerofill' option is incorrect");
        MSG(stderr, GB_CREATE_HELP_STR);
        LOG("cli", GB_LOG_ERROR, "Create failed while parsing argument "
                                 "to zerofill for <%s/%s>",
                                 cobj.volume, cobj.block_name);
        goto out;
      }
      break;
    case GB_CLI_CREATE_STORAGE:
      GB_STRCPYSTATIC(cobj.storage, options[optind++]);
      TAKE_SIZE=false;
      break;
    case GB_CLI_CREATE_IO_TIMEOUT:
      if (isNumber(options[optind])) {
        sscanf(options[optind++], "%u", &cobj.io_timeout);
        if (cobj.io_timeout < 1) {
          MSG(stderr, "'io-timeout' should equal or larger than 1 second");
          MSG(stderr, GB_CREATE_HELP_STR);
          LOG("cli", GB_LOG_ERROR,
              "failed while parsing io-timeout for block <%s/%s>",
              cobj.volume, cobj.block_name);
        goto out;
        }
      } else {
        MSG(stderr, "'io-timeout' option is incorrect, hint: should be uint type");
        MSG(stderr, GB_CREATE_HELP_STR);
        LOG("cli", GB_LOG_ERROR, "failed while parsing io-timeout for block <%s/%s>",
            cobj.volume, cobj.block_name);
        goto out;
      }
      break;
    case GB_CLI_CREATE_RBSIZE:
      if (isNumber(options[optind])) {
        sscanf(options[optind++], "%u", &cobj.rb_size);
        if (cobj.rb_size < 1 || cobj.rb_size > 1024) {
          MSG(stderr, "'ring-buffer' should be in range [1MB - 1024MB]");
          MSG(stderr, GB_CREATE_HELP_STR);
          LOG("cli", GB_LOG_ERROR,
              "failed while parsing ring-buffer range [1MB - 1024MB] for block <%s/%s>",
              cobj.volume, cobj.block_name);
        goto out;
        }
      } else {
        MSG(stderr, "'ring-buffer' option is incorrect, hint: should be uint type");
        MSG(stderr, GB_CREATE_HELP_STR);
        LOG("cli", GB_LOG_ERROR, "failed while parsing ring-buffer for block <%s/%s>",
            cobj.volume, cobj.block_name);
        goto out;
      }
      break;
    case GB_CLI_CREATE_BLKSIZE:
      if (isNumber(options[optind])) {
        sscanf(options[optind++], "%u", &cobj.blk_size);
        if (cobj.blk_size % 512) {
          MSG(stderr, "'block-size' should be aligned to 512 bytes");
          MSG(stderr, GB_CREATE_HELP_STR);
          LOG("cli", GB_LOG_ERROR,
              "failed while parsing block-size aligned to 512 bytes for block <%s/%s>",
              cobj.volume, cobj.block_name);
        goto out;
        }
      } else {
        MSG(stderr, "'block-size' option is incorrect, hint: should be uint type");
        MSG(stderr, GB_CREATE_HELP_STR);
        LOG("cli", GB_LOG_ERROR, "failed while parsing block-size for block <%s/%s>",
            cobj.volume, cobj.block_name);
        goto out;
      }
      break;
    case GB_CLI_CREATE_OPT_MAX:
    default:
      MSG(stderr, "unknown option '%s'", options[optind - 1]);
      MSG(stderr, GB_CREATE_HELP_STR);
      LOG("cli", GB_LOG_ERROR, "received an unknown option '%s' for block <%s/%s>",
          options[optind - 1], cobj.volume, cobj.block_name);
      goto out;
    }
  }

  if (TAKE_SIZE) {
    if (argcount - optind != 2) {
      MSG(stderr, "Inadequate arguments for create:\n%s", GB_CREATE_HELP_STR);
      LOG("cli", GB_LOG_ERROR,
          "failed with Inadequate args for create block %s on volume %s with hosts %s",
          cobj.block_name, cobj.volume, cobj.block_hosts);
      goto out;
    }
  } else {
    if (PREALLOC_OPT || ZEROFILL_OPT) {
      MSG(stderr, "Inadequate arguments for create:\n%s", GB_CREATE_HELP_STR);
      MSG(stderr, "Hint: do not use [prealloc <full|no>] or [zerofill <yes|no>] in combination with [storage <filename>] option");
      LOG("cli", GB_LOG_ERROR,
          "failed with Inadequate args for create block %s on volume %s with hosts %s",
          cobj.block_name, cobj.volume, cobj.block_hosts);
      goto out;
    }

    if (argcount - optind != 1) {
      MSG(stderr, "Inadequate arguments for create:\n%s", GB_CREATE_HELP_STR);
      MSG(stderr, "Hint: do not use [size] in combination with [storage <filename>] option");
      LOG("cli", GB_LOG_ERROR,
          "failed with Inadequate args for create block %s on volume %s with hosts %s",
          cobj.block_name, cobj.volume, cobj.block_hosts);
      goto out;
    }
  }

  if (cobj.zerofill && !cobj.prealloc) {
    MSG(stderr, "'zerofill yes' requires 'prealloc full'");
    MSG(stderr, GB_CREATE_HELP_STR);
    LOG("cli", GB_LOG_ERROR, "zerofill without prealloc for block <%s/%s>",
        cobj.volume, cobj.block_name);
    ret = -1;
    goto out;
  }

  if (GB_STRDUP(cobj.block_hosts, options[optind++]) < 0) {
    LOG("cli", GB_LOG_ERROR, "failed while parsing servers for block <%s/%s>",
        cobj.volume, cobj.block_name);
    goto out;
  }

  /* defend on the use of hostnames */
  ret = glusterBlockIsAddrListAcceptable(cobj.mpath, cobj.block_hosts);
  if (ret < 0) {
    MSG(stderr, "hostnames are not supported with gluster-block, use ips only");
    MSG(stderr, "Hint: if you are already using ips, make sure there are no typos");
  } else if (ret > 0) {
    MSG(stderr, "number of ip's in the list passed are not matching HA count requested");
  }
  if (ret) {
    LOG("cli", GB_LOG_ERROR,
        "failed while parsing the host-list for create block %s on volume %s with hosts %s",
        cobj.block_name, cobj.volume, cobj.block_hosts);
    ret = -1;
    goto out;
  }

  if (TAKE_SIZE) {
    sparse_ret = glusterBlockParseSize("cli", options[optind], cobj.blk_size);
    if (sparse_ret < 0) {
      MSG(stderr, "'[size]' is incorrect");
      MSG(stderr, GB_CREATE_HELP_STR);
      LOG("cli", GB_LOG_ERROR, "failed while parsing size for block <%s/%s>",
          cobj.volume, cobj.block_name);
      goto out;
    }
    cobj.size = sparse_ret;  /* size is unsigned long long */
  }

  getCommandString(&cobj.cmd, argcount, options);
  cobj.async = true;
  ret = glusterBlockCliRPC_1(&cobj, CREATE_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR,
        "failed creating block %s on volume %s with hosts %s",
        cobj.block_name, cobj.volume, cobj.block_hosts);
  }

 out:
  GB_FREE(cobj.block_hosts);
  GB_FREE(cobj.cmd);

  return ret;
}


/* hosts <volname> rebalance [dry-run] */
static int
glusterBlockHostsRebalance(int argcount, char **options, int json)
{
  blockRebalanceCli cobj = {{0},};
  int ret = -1;


  if (argcount == 4) {
    if (strcmp(options[3], "dry-run")) {
      MSG(stderr, "unknown option '%s' for hosts rebalance:\n%s", options[3],
          GB_HOSTS_HELP_STR);
      return -1;
    }
    cobj.dry_run = true;
  }
  cobj.json_resp = json;
  cobj.async = true;
  GB_STRCPYSTATIC(cobj.volume, options[1]);
  getCommandString(&cobj.cmd, argcount, options);

  ret = glusterBlockCliRPC_1(&cobj, REBALANCE_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "failed rebalancing volume %s", cobj.volume);
  }
  GB_FREE(cobj.cmd);

  return ret;
}


/*
 * hosts <volname> <host> maintenance start [force]
 * hosts <volname> <host> maintenance stop [force] [rebalance]
 */
static int
glusterBlockHostsMaintenance(int argcount, char **options, int json)
{
  blockHostMaintCli cobj = {{0},};
  int optind = 5;
  int ret = -1;


  if (argcount < 5) {
    MSG(stderr, "Inadequate arguments for hosts maintenance:\n%s",
        GB_HOSTS_HELP_STR);
    return -1;
  }
  if (!strcmp(options[4], "start")) {
    cobj.start = true;
  } else if (strcmp(options[4], "stop")) {
    MSG(stderr, "unknown option '%s' for hosts maintenance, expecting start "
        "or stop:\n%s", options[4], GB_HOSTS_HELP_STR);
    return -1;
  }
  for (; optind < argcount; optind++) {
    if (!strcmp(options[optind], "force") && !cobj.force) {
      cobj.force = true;
    } else if (!cobj.start && !strcmp(options[optind], "rebalance") &&
               !cobj.rebalance) {
      cobj.rebalance = true;
    } else {
      MSG(stderr, "unknown option '%s' for hosts maintenance %s:\n%s",
          options[optind], options[4], GB_HOSTS_HELP_STR);
      return -1;
    }
  }
  if (strlen(options[2]) >= sizeof(cobj.host)) {
    MSG(stderr, "invalid host '%s'", options[2]);
    return -1;
  }
  GB_STRCPYSTATIC(cobj.volume, options[1]);
  GB_STRCPYSTATIC(cobj.host, options[2]);
  cobj.json_resp = json;
  cobj.async = true;
  getCommandString(&cobj.cmd, argcount, options);

  ret = glusterBlockCliRPC_1(&cobj, HOST_MAINT_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "failed maintenance %s of host %s on volume %s",
        options[4], cobj.host, cobj.volume);
  }
  GB_FREE(cobj.cmd);

  return ret;
}


static int
glusterBlockHosts(int argcount, char **options, int json)
{
  blockHostsCli cobj = {{0},};
  int ret = -1;


  if (argcount < 2 || argcount > 7) {
    MSG(stderr, "Inadequate arguments for hosts:\n%s", GB_HOSTS_HELP_STR);
    return -1;
  }
  cobj.json_resp = json;

  if (!glusterBlockIsVolListAcceptable(options[1]) || strchr(options[1], ',')) {
    MSG(stderr, "volume name(%s) should contain only aplhanumeric,'-' "
        "and '_' characters", options[1]);
    return -1;
  }
  GB_STRCPYSTATIC(cobj.volume, options[1]);

  if (argcount >= 3 && !strcmp(options[2], "rebalance")) {
    if (argcount > 4) {
      MSG(stderr, "unknown option '%s' for hosts rebalance:\n%s", options[4],
          GB_HOSTS_HELP_STR);
      return -1;
    }
    return glusterBlockHostsRebalance(argcount, options, json);
  }
  if (argcount >= 4 && !strcmp(options[3], "maintenance")) {
    return glusterBlockHostsMaintenance(argcount, options, json);
  }
  /* hosts <volname> [<host>] metrics */
  if ((argcount == 3 && !strcmp(options[2], "metrics")) ||
      (argcount == 4 && !strcmp(options[3], "metrics"))) {
    if (argcount == 4) {
      if (strlen(options[2]) >= sizeof(cobj.host)) {
        MSG(stderr, "invalid host '%s'", options[2]);
        return -1;
      }
      GB_STRCPYSTATIC(cobj.host, options[2]);
    }
    ret = glusterBlockCliRPC_1(&cobj, HOST_METRICS_CLI);
    if (ret) {
      LOG("cli", GB_LOG_ERROR, "failed getting the metrics of the hosts of "
          "volume %s", cobj.volume);
    }
    return ret;
  }
  if (argcount >= 4) {
    MSG(stderr, "unknown option '%s' for hosts:\n%s", options[3],
        GB_HOSTS_HELP_STR);
    return -1;
  }

  if (argcount == 3) {
    if (strlen(options[2]) >= sizeof(cobj.host)) {
      MSG(stderr, "invalid host '%s'", options[2]);
      return -1;
    }
    GB_STRCPYSTATIC(cobj.host, options[2]);
  }

  ret = glusterBlockCliRPC_1(&cobj, HOSTS_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "failed getting hosts of volume %s",
        cobj.volume);
  }

  return ret;
}


static int
glusterBlockStatus(int argcount, char **options, int json)
{
  blockStatusCli cobj = {{0},};
  int ret = -1;


  if (argcount != 2 && argcount != 3) {
    MSG(stderr, "Inadequate arguments for status:\n%s", GB_STATUS_HELP_STR);
    return -1;
  }
  cobj.json_resp = json;

  if (argcount == 3) {
    if (strlen(options[2]) >= sizeof(cobj.op_id)) {
      MSG(stderr, "invalid operation id '%s'", options[2]);
      return -1;
    }
    GB_STRCPYSTATIC(cobj.op_id, options[2]);
  }

  if (!glusterBlockIsVolListAcceptable(options[1]) || strchr(options[1], ',')) {
    MSG(stderr, "volume name(%s) should contain only aplhanumeric,'-' "
        "and '_' characters", options[1]);
    return -1;
  }
  GB_STRCPYSTATIC(cobj.volume, options[1]);

  ret = glusterBlockCliRPC_1(&cobj, STATUS_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "failed getting status of volume %s",
        cobj.volume);
  }

  return ret;
}


static int
glusterBlockVolumes(int argcount, char **options, int json)
{
  blockVolumesCli cobj = {0};
  int ret;


  GB_ARGCHECK_OR_RETURN(argcount, 1, "volumes", GB_VOLUMES_HELP_STR);
  cobj.json_resp = json;

  ret = glusterBlockCliRPC_1(&cobj, VOLUMES_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "%s", "failed listing the volumes");
  }

  return ret;
}


/*
 * 'version' alone prints the version of the cli as before, with a volume or
 * --json* it asks gluster-blockd (and the hosts of the volume).
 */
static int
glusterBlockVersion(int argcount, char **options, int json)
{
  blockVersionCli cobj = {{0},};
  int ret;


  if (argcount > 2) {
    MSG(stderr, "Inadequate arguments for version:\n%s", GB_VERSION_HELP_STR);
    return -1;
  }
  if (argcount == 1 && !json) {
    MSG(stdout, "%s", argp_program_version);
    return 0;
  }
  cobj.json_resp = json;

  if (argcount == 2) {
    if (!glusterBlockIsVolListAcceptable(options[1]) ||
        strchr(options[1], ',')) {
      MSG(stderr, "volume name(%s) should contain only aplhanumeric,'-' "
          "and '_' characters", options[1]);
      return -1;
    }
    GB_STRCPYSTATIC(cobj.volume, options[1]);
  }

  ret = glusterBlockCliRPC_1(&cobj, VERSION_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "%s", "failed getting the daemon version");
  }

  return ret;
}


static int
glusterBlockList(int argcount, char **options, int json)
{
  blockListCli cobj = {{0},};
  int ret = -1;


  GB_ARGCHECK_OR_RETURN(argcount, 2, "list", GB_LIST_HELP_STR);
  cobj.json_resp = json;

  GB_STRCPYSTATIC(cobj.volume, options[1]);

  ret = glusterBlockCliRPC_1(&cobj, LIST_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "failed listing blocks from volume %s",
        cobj.volume);
  }

  return ret;
}


static int
glusterBlockDelete(int argcount, char **options, int json)
{
  blockDeleteCli dobj = {{0},};
  size_t optind = 1;
  int ret = -1;


  if (argcount < 2 || argcount > 5) {
    MSG(stderr, "Inadequate arguments for delete:\n%s", GB_DELETE_HELP_STR);
    return -1;
  }

  dobj.json_resp = json;

  /* default: delete storage */
  dobj.unlink = 1;

  if (glusterBlockParseVolumeBlock (options[optind++], dobj.volume,
                                    dobj.block_name, sizeof(dobj.volume),
                                    sizeof(dobj.block_name), GB_DELETE_HELP_STR,
                                    "delete")) {
    goto out;
  }

  if ((argcount - optind) && !strcmp(options[optind], "unlink-storage")) {
    optind++;
    ret = convertStringToTrillianParse(options[optind++]);
    if(ret >= 0) {
      dobj.unlink = ret;
    } else {
      MSG(stderr, "'unlink-storage' option is incorrect");
      MSG(stderr, GB_DELETE_HELP_STR);
      LOG("cli", GB_LOG_ERROR, "Delete failed while parsing argument "
                               "to unlink-storage  for <%s/%s>",
                               dobj.volume, dobj.block_name);
      goto out;
    }
  }

  if ((argcount - optind) && !strcmp(options[optind], "force")) {
    optind++;
    dobj.force = true;
  }

  if (argcount - optind) {
    MSG(stderr, "Unknown option: '%s'\n%s", options[optind], GB_DELETE_HELP_STR);
    LOG("cli", GB_LOG_ERROR, "Delete failed parsing argument unknow option '%s'"
        " for <%s/%s>", options[optind], dobj.volume, dobj.block_name);
    goto out;
  }

  getCommandString(&dobj.cmd, argcount, options);

  /* in background like create, --wait waits for the result */
  ret = glusterBlockCliRPC_1(&dobj, DELETE_ASYNC_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "failed deleting block %s on volume %s",
        dobj.block_name, dobj.volume);
  }

 out:
  GB_FREE(dobj.cmd);

  return ret;
}

static int
glusterBlockReload(int argcount, char **options, int json)
{
  blockReloadCli robj = {{0},};
  int ret = -1;


  if (argcount < 2 || argcount > 3) {
    MSG(stderr, "Inadequate arguments for replace:\n%s", GB_RELOAD_HELP_STR);
    return -1;
  }

  robj.json_resp = json;

  if (glusterBlockParseVolumeBlock (options[1], robj.volume, robj.block_name,
                                    sizeof(robj.volume), sizeof(robj.block_name),
                                    GB_RELOAD_HELP_STR, "reload")) {
    goto out;
  }

  if (argcount == 3) {
    if (strcmp(options[2], "force")) {
      MSG(stderr, "unknown option '%s' for reload:\n%s", options[2], GB_RELOAD_HELP_STR);
      return -1;
    } else {
      robj.force = true;
    }
  }

  getCommandString(&robj.cmd, argcount, options);

  ret = glusterBlockCliRPC_1(&robj, RELOAD_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR,
        "failed reload of block %s on volume %s",
        robj.block_name, robj.volume);
  }

 out:

  return ret;
}

static int
glusterBlockInfo(int argcount, char **options, int json)
{
  blockInfoCli cobj = {{0},};
  int ret = -1;


  GB_ARGCHECK_OR_RETURN(argcount, 2, "info", GB_INFO_HELP_STR);
  cobj.json_resp = json;

  if (glusterBlockParseVolumeBlock (options[1], cobj.volume, cobj.block_name,
                                    sizeof(cobj.volume), sizeof(cobj.block_name),
                                    GB_INFO_HELP_STR, "info")) {
    goto out;
  }

  ret = glusterBlockCliRPC_1(&cobj, INFO_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR,
        "failed getting info of block %s on volume %s",
        cobj.block_name, cobj.volume);
  }

 out:

  return ret;
}


static int
glusterBlockReplace(int argcount, char **options, int json)
{
  blockReplaceCli robj = {{0},};
  int ret = -1;
  int optind = 1;


  if (argcount < 4 || argcount > 5) {
    MSG(stderr, "Inadequate arguments for replace:\n%s", GB_REPLACE_HELP_STR);
    return -1;
  }

  if (glusterBlockParseVolumeBlock(options[optind++], robj.volume, robj.block_name,
                                   sizeof(robj.volume), sizeof(robj.block_name),
                                   GB_REPLACE_HELP_STR, "replace")) {
    goto out;
  }

  if (!glusterBlockIsAddrAcceptable(options[optind])) {
    MSG(stderr, "host addr (%s) should be a valid ip address\n%s",
        options[optind], GB_REPLACE_HELP_STR);
    goto out;
  }
  GB_STRCPYSTATIC(robj.old_node, options[optind++]);

  if (!glusterBlockIsAddrAcceptable(options[optind])) {
    MSG(stderr, "host addr (%s) should be a valid ip address\n%s",
        options[optind], GB_REPLACE_HELP_STR);
    goto out;
  }
  GB_STRCPYSTATIC(robj.new_node, options[optind++]);

  if (!strcmp(robj.old_node, robj.new_node)) {
    MSG(stderr, "<old-node> (%s) and <new-node> (%s) cannot be same\n%s",
        robj.old_node, robj.new_node, GB_REPLACE_HELP_STR);
    goto out;
  }

  robj.json_resp = json;

  if (argcount == 5) {
    if (strcmp(options[optind], "force")) {
      MSG(stderr, "unknown option '%s' for replace:\n%s", options[optind], GB_REPLACE_HELP_STR);
      return -1;
    } else {
      robj.force = true;
    }
  }

  getCommandString(&robj.cmd, argcount, options);
  ret = glusterBlockCliRPC_1(&robj, REPLACE_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "failed replace on volume %s",
        robj.volume);
  }

 out:
  GB_FREE(robj.cmd);

  return ret;
}


static int
glusterBlockGenConfig(int argcount, char **options, int json)
{
  blockGenConfigCli robj = {0,};
  int ret = -1;
  int optind = 1;


  GB_ARGCHECK_OR_RETURN(argcount, 4, "genconfig", GB_GENCONF_HELP_STR);

  if (!glusterBlockIsVolListAcceptable(options[optind])) {
    MSG(stderr, "volume list(%s) should be delimited by '%c' character only\n%s",
        options[optind], GB_DELIMITER, GB_GENCONF_HELP_STR);
    goto out;
  }

  GB_STRDUP(robj.volume, options[optind++]);

  if (!strcmp(options[optind++], "enable-tpg")) {
    if (!glusterBlockIsAddrAcceptable(options[optind])) {
      MSG(stderr, "host addr (%s) should be a valid ip address\n%s",
          options[optind -1], GB_REPLACE_HELP_STR);
      goto out;
    }
    GB_STRCPYSTATIC(robj.addr, options[optind]);
  } else {
      MSG(stderr, "unknown option '%s' for genconfig:\n%s", options[optind -1], GB_GENCONF_HELP_STR);
      goto out;
  }
  robj.json_resp = json;

  ret = glusterBlockCliRPC_1(&robj, GENCONF_CLI);
  if (ret) {
    LOG("cli", GB_LOG_ERROR, "failed genconfig on volume %s", robj.volume);
  }

 out:
  GB_FREE(robj.volume);

  return ret;
}


static int
glusterBlockParseArgs(int count, char **options, size_t opt, int json)
{
  int ret = 0;


  while (1) {
    switch (opt) {
    case GB_CLI_CREATE:
      ret = glusterBlockCreate(count, options, json);
      if (ret && ret != EEXIST) {
        LOG("cli", GB_LOG_ERROR, FAILED_CREATE);
      }
      goto out;

    case GB_CLI_LIST:
      ret = glusterBlockList(count, options, json);
      if (ret) {
        LOG("cli", GB_LOG_ERROR, FAILED_LIST);
      }
      goto out;

    case GB_CLI_STATUS:
      ret = glusterBlockStatus(count, options, json);
      if (ret) {
        LOG("cli", GB_LOG_ERROR, FAILED_STATUS);
      }
      goto out;

    case GB_CLI_HOSTS:
      ret = glusterBlockHosts(count, options, json);
      if (ret) {
        LOG("cli", GB_LOG_ERROR, FAILED_HOSTS);
      }
      goto out;

    case GB_CLI_INFO:
      ret = glusterBlockInfo(count, options, json);
      if (ret) {
        LOG("cli", GB_LOG_ERROR, FAILED_INFO);
      }
      goto out;

    case GB_CLI_MODIFY:
      ret = glusterBlockModify(count, options, json);
      if (ret) {
        LOG("cli", GB_LOG_ERROR, FAILED_MODIFY);
      }
      goto out;

    case GB_CLI_REPLACE:
      ret = glusterBlockReplace(count, options, json);
      if (ret) {
        LOG("cli", GB_LOG_ERROR, FAILED_REPLACE);
      }
      goto out;

    case GB_CLI_GENCONFIG:
      ret = glusterBlockGenConfig(count, options, json);
      if (ret) {
        LOG("cli", GB_LOG_ERROR, FAILED_GENCONFIG);
      }
      goto out;

    case GB_CLI_DELETE:
      ret = glusterBlockDelete(count, options, json);
      if (ret) {
        LOG("cli", GB_LOG_ERROR, FAILED_DELETE);
      }
      goto out;

    case GB_CLI_RELOAD:
      ret = glusterBlockReload(count, options, json);
      if (ret) {
        LOG("cli", GB_LOG_ERROR, FAILED_RELOAD);
      }
      goto out;

    case GB_CLI_HELP:
    case GB_CLI_HYPHEN_HELP:
    case GB_CLI_USAGE:
    case GB_CLI_HYPHEN_USAGE:
      glusterBlockHelp();
      goto out;

    case GB_CLI_VOLUMES:
      ret = glusterBlockVolumes(count, options, json);
      goto out;

    case GB_CLI_VERSION:
      ret = glusterBlockVersion(count, options, json);
      goto out;

    case GB_CLI_HYPHEN_VERSION:
      MSG(stdout, "%s", argp_program_version);
      goto out;

    default:
      ret = -1;
      goto out;
    }
  }

 out:
  return ret;
}


int
main(int argc, char *argv[])
{
  size_t opt = 0;
  int count = 1;
  int args = argc;
  int json = GB_JSON_NONE;
  char *env;
  int ret;


  if (argc <= 1) {
    glusterBlockHelp();
    goto fail;
  }

  if (initGbConfig()) {
    goto fail;
  }

  if(initLogging()) {
    goto fail;
  }

  if ((env = getenv("GB_CLI_WAIT")) &&
      convertStringToTrillianParse(env) == 1) {
    cliOptWait = true;
  }

  while (1) {
    opt = glusterBlockCLIOptEnumParse(argv[count]);
    if (opt < 1 || opt >= GB_CLI_OPT_MAX) {
      MSG(stderr, "Unknown option: %s", argv[count]);
      goto fail;
    }
    if (opt == GB_CLI_TIMEOUT) {
      if (args <= 3) {     /* some command is manditory */
        glusterBlockHelp();
        goto fail;
      }

      if (isNumber(argv[count + 1])) {
        sscanf(argv[count + 1], "%ld", &cliOptTimeout);
      } else {
        MSG(stderr, "'timeout' option is incorrect, check usage.");
        MSG(stderr, "hint: timeout argument accept only time in seconds.");
        goto fail;
      }
      args = args - 2;
      count = count + 2;
      continue;
    }
    if (opt == GB_CLI_YES) {
      if (args <= 2) {     /* some command is manditory */
        glusterBlockHelp();
        goto fail;
      }
      cliOptYes = true;
      args = args - 1;
      count = count + 1;
      continue;
    }
    if (opt == GB_CLI_WAIT) {
      if (args <= 2) {     /* some command is manditory */
        glusterBlockHelp();
        goto fail;
      }
      cliOptWait = true;
      args = args - 1;
      count = count + 1;
      continue;
    }

    /* the command itself is not a json option: '--help', '--version' */
    if (count < argc - 1) {
      json = jsonResponseFormatParse(argv[argc-1]);
    }
    if (json == GB_JSON_MAX) {
      MSG(stderr, "expecting '--json*', got '%s'",
          argv[argc-1]);
      return -1;
    } else if (json != GB_JSON_NONE) {
      args = args - 1; /*Commands don't need to handle json*/
    }
    break;
  }

  ret = glusterBlockParseArgs(args - 1, &argv[count], opt, json);

  finiGbConfig();

  return ret;

 fail:
  finiGbConfig();
  exit(EXIT_FAILURE);
}
