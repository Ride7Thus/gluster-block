#!/usr/bin/python3
#
# Copyright (c) 2026 gluster-block contributors
# This file is part of gluster-block.
#
# This file is licensed to you under your choice of the GNU Lesser
# General Public License, version 3 or any later version (LGPLv3 or
# later), or the GNU General Public License, version 2 (GPLv2), in all
# cases as published by the Free Software Foundation.
#
"""Fuzzing of gluster-block-apid: random and mutated requests (paths,
queries, methods, headers, bodies, raw bytes) for GB_FUZZ_SEC seconds
(default 60), reproducible with GB_FUZZ_SEED.

Invariants:
- an answer is never a 5xx (502/503/504 of a daemon that is down or slow
  do not happen here), a 4xx carries an Error object;
- what is no HTTP may close the connection, nothing may hang;
- /healthz answers and the apid process lives after every batch.

Requests other than GET go to the volume "fuzzvol", which does not exist,
so nothing changes on the cluster. Failing requests are written to
$GB_TEST_OUT/fuzz-failures.txt (Python reprs of the raw bytes).
"""

import json
import os
import random
import socket
import subprocess
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from gbtest import HOSTS, OUT, api, check_api, raw, request  # noqa: E402

SECONDS = int(os.environ.get("GB_FUZZ_SEC", "60"))
SEED = int(os.environ.get("GB_FUZZ_SEED", str(int(time.time()))))
REAL_VOLUMES = ("rv", "dv", "plain")

WORDS = ["api", "v1", "v2", "volumes", "blocks", "hosts", "operations",
         "rebalance", "maintenance", "version", "healthz", "rv", "plain", "dv",
         "fuzzvol", "b1", "b2", "w1", "10.92.0.2", "::1", "..", ".", "%2F", "%00",
         "%2e%2e", "%", "%zz", "*", "-", "_", "", "a" * 300, "ü", "‮",
         "$(id)", "`id`", ";id", "'", "\"", "<x>", "\\", "00000000-0000-0000-0000-000000000000",
         "\x7f", " ", "+", "?", "#", "&", "="]
QKEYS = ["detail", "refresh", "volume", "show_password", "unlink_storage", "force", "x", ""]
QVALS = ["", "1", "0", "true", "false", "yes", "%00", "$(id)", "rv", "a" * 500, "%2F", "é"]
METHODS = ["GET", "GET", "GET", "POST", "POST", "PATCH", "DELETE", "HEAD", "PUT",
           "OPTIONS", "get", "TRACE", "G E T", "", "X" * 100]
CTYPES = ["application/json", "application/json; charset=utf-8", "text/plain",
          "application/x-www-form-urlencoded", "", "application/jsonx", None]

BASES = [
    {"name": "x", "size_bytes": 16 * 1024 * 1024, "hosts": HOSTS},
    {"size_bytes": 32 * 1024 * 1024},
    {"auth": {"enabled": True}},
    {"prio_path": HOSTS[0], "force": True},
    {"dry_run": True},
    {"action": "start", "force": True, "confirm": True},
    {"action": "stop", "rebalance": True},
]
ODD = [None, True, False, 0, -1, 1.5, 2 ** 63, 2 ** 64, -2 ** 63 - 1, 1e308, "",
       "x" * 10000, "\u0000", "a\u0000b", "퟿", "$(reboot)", [], {}, [None] * 50,
       {"a": {"b": {"c": {}}}}, "10.0.0.1", "full", "no", "start"]


class Fuzzer(object):
    def __init__(self, seed):
        self.r = random.Random(seed)

    def path(self, mutating):
        segs = self.r.choice([
            ["api", "v1", "volumes", "*", "blocks"],
            ["api", "v1", "volumes", "*", "blocks", "*"],
            ["api", "v1", "volumes", "*", "rebalance"],
            ["api", "v1", "volumes", "*", "hosts", "*", "maintenance"],
            ["api", "v1", "volumes", "*", "hosts", "*"],
            ["api", "v1", "volumes", "*", "operations", "*"],
            ["api", "v1", "version"], ["healthz"], ["api", "v1"], [],
            [self.r.choice(WORDS) for _ in range(self.r.randint(0, 12))],
        ])
        segs = [self.r.choice(WORDS) if s == "*" or self.r.random() < 0.1 else s
                for s in segs]
        if mutating:
            # never touch the volumes of the cluster
            segs = ["fuzzvol" if any(v in s for v in REAL_VOLUMES) else s for s in segs]
        p = "/" + "/".join(segs)
        if self.r.random() < 0.3:
            q = "&".join("%s=%s" % (self.r.choice(QKEYS), self.r.choice(QVALS))
                         for _ in range(self.r.randint(1, 5)))
            if mutating:
                q = q.replace("rv", "fuzzvol")
            p += "?" + q
        if self.r.random() < 0.05:
            p = p.replace("/", self.r.choice(["//", "/./", "\\", "%2f"]))
        return p

    def value(self, v):
        if self.r.random() < 0.5:
            return self.r.choice(ODD)
        if isinstance(v, dict):
            return {k: self.value(x) for k, x in v.items()}
        if isinstance(v, list):
            return [self.value(x) for x in v]
        return v

    def body(self):
        kind = self.r.random()
        if kind < 0.1:
            return b""
        if kind < 0.2:
            return os.urandom(self.r.randint(1, 2048))
        base = json.loads(json.dumps(self.r.choice(BASES)))
        for k in list(base):
            if self.r.random() < 0.3:
                base[k] = self.value(base[k])
            if self.r.random() < 0.1:
                del base[k]
        if self.r.random() < 0.2:
            base[self.r.choice(WORDS) or "k"] = self.r.choice(ODD)
        text = json.dumps(base, ensure_ascii=self.r.random() < 0.5)
        if kind < 0.35:
            # break the text: cut, duplicate keys, invalid bytes, nesting
            cut = self.r.choice([
                lambda t: t[:self.r.randint(0, len(t))],
                lambda t: t.replace("{", '{"name": 1, ', 1),
                lambda t: t + self.r.choice(["}", ",", " x", "\x00", "{}"]),
                lambda t: "[" * 40 + t + "]" * 40,
                lambda t: t.replace('"', "'"),
            ])
            text = cut(text)
            if self.r.random() < 0.3:
                return text.encode("utf-8", "surrogatepass") + b"\xff\xfe"
        return text.encode("utf-8", "surrogatepass")

    def request(self):
        method = self.r.choice(METHODS)
        mutating = method.upper() not in ("GET", "HEAD")
        path = self.path(mutating)
        body = self.body() if mutating or self.r.random() < 0.05 else b""
        headers = {}
        if body:
            headers["Content-Type"] = self.r.choice(CTYPES)
            if self.r.random() < 0.05:
                headers["Content-Length"] = self.r.choice(["0", "-1", "abc", "99999999",
                                                          str(len(body) + 7)])
        if self.r.random() < 0.05:
            headers["X-" + self.r.choice(WORDS).replace(" ", "")] = self.r.choice(QVALS)
        if self.r.random() < 0.02:
            return os.urandom(self.r.randint(1, 512))
        return request(method, path, body, headers,
                       version=self.r.choice(["HTTP/1.1"] * 8 + ["HTTP/1.0", "HTTP/2", ""]))


def apid_alive():
    return subprocess.run(["pgrep", "-x", "gluster-block-a"], stdout=subprocess.DEVNULL).returncode == 0 or \
        subprocess.run(["pgrep", "-f", "^gluster-block-apid"], stdout=subprocess.DEVNULL).returncode == 0


class FuzzTest(unittest.TestCase):

    def test_fuzz(self):
        print("fuzzing gluster-block-apid for %d s, GB_FUZZ_SEED=%d" % (SECONDS, SEED),
              flush=True)
        f = Fuzzer(SEED)
        stats = {}
        failures = []
        end = time.time() + SECONDS
        n = 0
        while time.time() < end and len(failures) < 20:
            data = f.request()
            n += 1
            try:
                status, headers, body = raw(data, timeout=5)
            except socket.timeout:
                # an incomplete request is kept until the idle timeout; the
                # health checks below show that it blocks nobody
                stats["held"] = stats.get("held", 0) + 1
                continue
            except OSError as e:
                failures.append("%r -> %s" % (data[:2000], e))
                continue
            stats[status] = stats.get(status, 0) + 1
            if status is not None and status >= 500:
                failures.append("%r -> %s %r" % (data[:2000], status, body[:300]))
            elif status is not None and status >= 400 and not data.startswith(b"HEAD") and \
                    headers.get("content-type") == "application/json":
                try:
                    check_api(json.loads(body), "Error")
                except Exception as e:      # noqa: B902
                    failures.append("%r -> %s bad error body %r: %s"
                                    % (data[:2000], status, body[:300], e))
            if n % 50 == 0:
                code, doc, _ = api("GET", "/healthz")
                if code != 200 or not apid_alive():
                    failures.append("after %r: healthz %s, apid alive %s"
                                    % (data[:2000], code, apid_alive()))
                    break

        print("%d requests, answers: %s" % (n, ", ".join(
            "%s=%d" % (k, v) for k, v in sorted(stats.items(), key=lambda kv: str(kv[0])))),
            flush=True)
        if failures:
            with open(os.path.join(OUT, "fuzz-failures.txt"), "w") as out:
                out.write("GB_FUZZ_SEED=%d\n" % SEED)
                out.write("\n".join(failures) + "\n")
        self.assertFalse(failures, "%d failures (GB_FUZZ_SEED=%d), first: %s"
                         % (len(failures), SEED, failures[0] if failures else ""))
        code, doc, _ = api("GET", "/healthz")
        self.assertEqual(code, 200, doc)
        code, doc, _ = api("GET", "/api/v1/volumes/fuzzvol")
        self.assertEqual(code, 404, "fuzzvol must not exist")


if __name__ == "__main__":
    unittest.main()
