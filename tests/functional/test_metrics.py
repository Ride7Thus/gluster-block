#
# Copyright (c) 2026 gluster-block contributors
# This file is part of gluster-block.
#
# This file is licensed to you under your choice of the GNU Lesser
# General Public License, version 3 or any later version (LGPLv3 or
# later), or the GNU General Public License, version 2 (GPLv2), in all
# cases as published by the Free Software Foundation.
#
"""The metrics file of gluster-blockd (GB_METRICS_FILE, setup.sh writes
them to $GB_TEST_OUT/metrics/host<N>.prom every 2 s, the volume state
every 5 s): the text format as Prometheus parses it, the counters of a
create and a delete on all hosts, the state of the blocks on host 1.

Only host 1 runs glusterd in the test cluster: 'gluster volume info' of
the other hosts has no daemon to ask, so they report no volume state.
"""

import os
import re
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from gbtest import HOSTS, OUT, cli  # noqa: E402

VOL = "rv"
BLOCK = "mtr1"
METRICS = os.path.join(OUT, "metrics")

NAME = r"[a-zA-Z_:][a-zA-Z0-9_:]*"
LABEL = r'[a-zA-Z_][a-zA-Z0-9_]*="(?:[^"\\\n]|\\["\\n])*"'
SAMPLE = re.compile(r"^(%s)(?:\{(%s(?:,%s)*)?\})? (\S+)$" % (NAME, LABEL, LABEL))
PAIR = re.compile(r'([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"')


def parse(text):
    """{family: {"type": t, "samples": [(name, {labels}, value)]}}, strict"""
    families = {}
    current = None
    seen = set()
    for n, line in enumerate(text.splitlines(), 1):
        if line.startswith("# HELP "):
            name = line.split(" ", 3)[2]
            assert name not in families, "line %d: %s twice" % (n, name)
            families[name] = {"type": None, "samples": []}
            current = name
            continue
        if line.startswith("# TYPE "):
            _, _, name, kind = line.split(" ")
            assert name == current, "line %d: TYPE of %s after HELP of %s" % (n, name, current)
            assert kind in ("counter", "gauge", "histogram"), line
            families[name]["type"] = kind
            continue
        m = SAMPLE.match(line)
        assert m, "line %d is no sample: %r" % (n, line)
        name, labels, value = m.group(1), m.group(2) or "", m.group(3)
        base = re.sub(r"_(bucket|sum|count)$", "", name)
        fam = name if name in families else base
        assert fam == current, "line %d: %s outside its family %s" % (n, name, current)
        float(value)
        key = (name, labels)
        assert key not in seen, "line %d: series %s{%s} twice" % (n, name, labels)
        seen.add(key)
        families[fam]["samples"].append((name, dict(PAIR.findall(labels)), float(value)))
    for name, f in families.items():
        assert f["type"], "%s has no TYPE" % name
        assert f["samples"], "%s has no samples" % name
        if f["type"] == "counter":
            assert name.endswith("_total"), name
        if f["type"] == "histogram":
            check_histogram(name, f["samples"])
    return families


def check_histogram(name, samples):
    series = {}
    for sample, labels, value in samples:
        le = labels.pop("le", None)
        key = tuple(sorted(labels.items()))
        s = series.setdefault(key, {"buckets": [], "count": None, "sum": None})
        if sample.endswith("_bucket"):
            s["buckets"].append((float(le), value))
        elif sample.endswith("_count"):
            s["count"] = value
        else:
            s["sum"] = value
    for key, s in series.items():
        values = [v for _, v in s["buckets"]]
        assert values == sorted(values), "%s%s: buckets not cumulative" % (name, key)
        assert s["buckets"][-1][0] == float("inf"), "%s%s: no +Inf" % (name, key)
        assert s["buckets"][-1][1] == s["count"], "%s%s: +Inf != count" % (name, key)
        assert s["sum"] is not None and s["sum"] >= 0, name


def read(host, timeout=30, want=None):
    """the families of host N, waiting until @want(families) is true"""
    path = os.path.join(METRICS, "host%d.prom" % host)
    end = time.time() + timeout
    last = text = None
    while time.time() < end:
        try:
            with open(path) as f:
                text = f.read()
            last = parse(text)
            if not want or want(last):
                return last
        except FileNotFoundError:
            pass
        time.sleep(1)
    if last is None:
        raise AssertionError("metrics of host %d: no file" % host)
    # what the reading of the volume state gave, to tell slow from broken
    state = [line for line in text.splitlines()
             if re.match(r"gluster_block_(metrics_collect|metrics_meta|meta_|block_info|blocks|"
                         r"peer_up|host_maintenance)", line)]
    raise AssertionError("metrics of host %d: not as wanted after %d s:\n%s"
                         % (host, timeout, "\n".join(state)))


def state_timeout(host):
    """how long a change takes to show in the volume state of host N: the
    reading running now may have started before it, the next one has to
    finish. A reading opens every started volume without blocks again now
    and then (glfs_init), on a slow runner that is about a minute."""
    duration = value(read(host), "gluster_block_metrics_collect_duration_seconds")
    return max(40, int(2 * duration) + 15)


def value(families, name, **labels):
    """sum of the samples of @name whose labels contain @labels"""
    fam = families.get(re.sub(r"_(bucket|sum|count)$", "", name), {"samples": []})
    return sum(v for n, ls, v in fam["samples"]
               if n == name and all(ls.get(k) == w for k, w in labels.items()))


def has(families, name, **labels):
    fam = families.get(name, {"samples": []})
    return any(all(ls.get(k) == w for k, w in labels.items()) for _, ls, _ in fam["samples"])


class TestMetrics(unittest.TestCase):

    def test_10_files(self):
        for host in range(1, len(HOSTS) + 1):
            f = read(host)
            self.assertEqual(value(f, "gluster_block_info"), 1)
            version = f["gluster_block_info"]["samples"][0][1].get("version", "")
            self.assertRegex(version, r"^\d+\.\d+")
            self.assertGreater(value(f, "gluster_block_start_time_seconds"), 1.7e9)
            self.assertLess(abs(value(f, "gluster_block_metrics_timestamp_seconds") - time.time()), 30)
            self.assertEqual(value(f, "gluster_block_metrics_write_errors_total"), 0)
        # the first collection connects to every volume: it takes a while
        f = read(1, timeout=90, want=lambda f: "gluster_block_service_up" in f)
        self.assertTrue(has(f, "gluster_block_service_up", service="tcmu-runner"))
        self.assertTrue(has(f, "gluster_block_service_up", service="glusterd"))

    def test_20_create(self):
        cli("--wait", "create", "%s/%s" % (VOL, BLOCK), "ha", str(len(HOSTS)), ",".join(HOSTS),
            "16MiB", check=True)

        # the node that got the request: the cli request, the background
        # operation, the calls to the other hosts
        f = read(1, want=lambda f: value(f, "gluster_block_operations_total", op="create") > 0)
        self.assertGreater(value(f, "gluster_block_requests_total", op="create", source="cli",
                                 result="ok"), 0)
        self.assertGreater(value(f, "gluster_block_request_duration_seconds_count",
                                 op="create", source="cli"), 0)
        self.assertGreater(value(f, "gluster_block_operations_total", op="create", result="ok"), 0)
        self.assertEqual(value(f, "gluster_block_operations_running", op="create"), 0)
        self.assertGreater(value(f, "gluster_block_operation_duration_seconds_count", op="create"), 0)
        for peer in HOSTS[1:]:
            self.assertGreater(value(f, "gluster_block_remote_calls_total", peer=peer, result="ok"),
                               0, peer)
        self.assertGreater(value(f, "gluster_block_meta_lock_wait_seconds_count", volume=VOL), 0)
        self.assertGreater(value(f, "gluster_block_targetcli_runs_total"), 0)

        # the others got the remote create, in the server process
        for host in range(2, len(HOSTS) + 1):
            f = read(host, want=lambda f: value(f, "gluster_block_requests_total", source="remote") > 0)
            self.assertGreater(value(f, "gluster_block_targetcli_runs_total"), 0, host)

    def test_30_state(self):
        def ready(f):
            return has(f, "gluster_block_block_info", volume=VOL, block=BLOCK)

        f = read(1, timeout=state_timeout(1), want=ready)
        info = [ls for _, ls, _ in f["gluster_block_block_info"]["samples"] if ls.get("block") == BLOCK]
        self.assertEqual(info[0]["ha"], str(len(HOSTS)))
        self.assertRegex(info[0]["gbid"], r"^[0-9a-f-]{36}$")
        self.assertEqual(value(f, "gluster_block_block_size_bytes", volume=VOL, block=BLOCK), 16 << 20)
        self.assertEqual(value(f, "gluster_block_block_hosts_failed", volume=VOL, block=BLOCK), 0)
        self.assertTrue(has(f, "gluster_block_block_meta_state", volume=VOL, block=BLOCK,
                            state="CONFIGSUCCESS"))
        self.assertGreaterEqual(value(f, "gluster_block_blocks", volume=VOL), 1)
        self.assertTrue(has(f, "gluster_block_host_maintenance", volume=VOL, state="NONE"))
        self.assertTrue(has(f, "gluster_block_prio_paths", volume=VOL))
        for peer in HOSTS[1:]:
            self.assertEqual(value(f, "gluster_block_peer_up", volume=VOL, peer=peer), 1, peer)

    def test_40_delete(self):
        cli("--wait", "delete", "%s/%s" % (VOL, BLOCK), check=True)
        f = read(1, timeout=state_timeout(1),
                 want=lambda f: not has(f, "gluster_block_block_info", volume=VOL, block=BLOCK))
        self.assertGreater(value(f, "gluster_block_operations_total", op="delete", result="ok"), 0)
        self.assertFalse(has(f, "gluster_block_block_size_bytes", volume=VOL, block=BLOCK))

    def test_50_refused_counts_fail(self):
        # a request the daemon refuses is a failed request, not a crash
        before = value(read(1), "gluster_block_requests_total", op="create", source="cli",
                       result="fail")
        code, _ = cli("create", "nosuchvolume/x", "ha", "1", HOSTS[0], "1MiB")
        self.assertNotEqual(code, 0)
        # other tests failed creates too: wait for this one
        f = read(1, want=lambda f: value(f, "gluster_block_requests_total", op="create",
                                         source="cli", result="fail") > before and
                 value(f, "gluster_block_glfs_init_errors_total", volume="nosuchvolume") > 0)
        self.assertGreater(value(f, "gluster_block_glfs_init_errors_total", volume="nosuchvolume"), 0)


if __name__ == "__main__":
    unittest.main()
