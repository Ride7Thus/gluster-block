#
# Copyright (c) 2026 gluster-block contributors
# This file is part of gluster-block.
#
# This file is licensed to you under your choice of the GNU Lesser
# General Public License, version 3 or any later version (LGPLv3 or
# later), or the GNU General Public License, version 2 (GPLv2), in all
# cases as published by the Free Software Foundation.
#
"""Upgrade of gluster-blockd on volumes in use, from the last two releases.

What an upgrade promises within the major version (the 5 of 0.5.N, see
README "Upgrades"):

  1. the IQN of every block stays,
  2. the LIO configuration stays (configfs of every host),
  3. the new daemon makes no targetcli call that changes LIO,
  4. tcmu-runner is not touched (same process),
  6. reading does not rewrite the metadata on the volume,
  7. the new version manages the blocks of the old one.

(5, gluster-block-target not restarted, is a matter of the packages:
tests/upgrade/packages.sh.)

For each release three hosts run its gluster-blockd and create blocks of
the kinds it has (ha 1-3, CHAP, thin, ring buffer; 0.5.33: a moved prio
path, a host in maintenance) with its own cli; then the hosts move to this build one by one
(SIGTERM, new binary, as a package upgrade restarts the daemon) and the
state is compared after each step. A release of an older major version
may break 1-6 (announced by the major version), 7 still holds.
"""

import json
import os
import re
import shlex
import subprocess
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from gbtest import OUT, SRC, sh  # noqa: E402

MIB = 1 << 20


def release_tags():
    """the last two release tags before this build (a tag on HEAD is this
    build), or GB_TEST_UPGRADE_FROM"""
    want = os.environ.get("GB_TEST_UPGRADE_FROM")
    if want is not None:
        return want.split()
    out = subprocess.run(["git", "-c", "safe.directory=*", "-C", SRC, "tag", "--list", "v*",
                          "--no-contains", "HEAD"],
                         stdout=subprocess.PIPE, universal_newlines=True).stdout.split()
    tags = [t for t in out if re.match(r"^v\d+\.\d+\.\d+$", t)]
    tags.sort(key=lambda t: tuple(int(x) for x in t[1:].split(".")))
    return tags[-2:]


def major(version):
    """the major version: the 5 of 0.5.N"""
    return int(version.lstrip("v").split(".")[1])


def current_version():
    out = subprocess.run(["gluster-blockd", "--version"], stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, universal_newlines=True).stdout
    m = re.search(r"(\d+\.\d+\.\d+)", out)
    return m.group(1)


def configfs(n):
    """the LIO configuration of host N, as the targetcli stub keeps it"""
    root = "/tmp/cfg%d" % n
    tree = {}
    for d, dirs, files in os.walk(root):
        for f in files:
            if f == ".tgstub.lock":
                continue
            p = os.path.join(d, f)
            with open(p) as fh:
                tree[os.path.relpath(p, root)] = fh.read()
        # an empty directory (an ALUA group, a portal) is configuration too
        if not files and not dirs:
            tree[os.path.relpath(d, root) + "/"] = None
    return tree


def metadata(brick):
    """/block-meta on a brick of the volume: the journals and the xattrs"""
    meta = {}
    d = os.path.join(brick, "block-meta")
    for name in sorted(os.listdir(d)) + ["."]:
        p = os.path.join(d, name)
        if os.path.isfile(p):
            with open(p, "rb") as f:
                meta[name] = f.read()
        for x in os.listxattr(p):
            if x.startswith("user."):
                meta["%s@%s" % (name, x)] = os.getxattr(p, x)
    return meta


def tcmu_pid():
    return subprocess.run(["pgrep", "-x", "tcmu-runner"], stdout=subprocess.PIPE,
                          universal_newlines=True).stdout.split()


def lio_changes(n, since):
    """the targetcli calls of host N since @since that change LIO"""
    calls = []
    try:
        with open("/tmp/log%d/targetcli-calls.log" % n) as f:
            for line in f:
                c = json.loads(line)
                if c["t"] >= since and c["kind"] == "change":
                    calls.append(c)
    except FileNotFoundError:
        pass
    return calls


def diff(before, after):
    keys = sorted(set(before) | set(after))
    return [k for k in keys if before.get(k) != after.get(k)][:20]


class UpgradeBase:
    """one release: the subclasses below set TAG, the first host number and
    the volume (one per release: its hosts would narrow the capabilities of
    the volume for the other one)"""

    TAG = None
    FIRST = None
    VOL = None
    BRICK = None

    @classmethod
    def setUpClass(cls):
        out = sh("upgrade_cluster %s %d" % (cls.TAG, cls.FIRST)).stdout
        cls.hosts = [(int(n), ip) for n, ip in re.findall(r"^(\d+) (\d+\.\d+\.\d+\.\d+)$", out, re.M)]
        assert len(cls.hosts) == 3, out
        cls.old_cli = "%s/old/%s/sbin/gluster-block" % (OUT, cls.TAG)
        cls.version = cls.TAG.lstrip("v")
        cls.strict = major(cls.version) == major(current_version())
        cls.p = "u%s" % cls.version.replace(".", "")   # block name prefix
        cls.blocks = []
        cls.maintenance = None
        cls.create_old_blocks()

    @classmethod
    def tearDownClass(cls):
        n = cls.hosts[0][0]
        for b in cls.blocks:
            cls.cli(n, "gluster-block", "--wait", "delete", "%s/%s" % (cls.VOL, b), "force")

    # -- helpers ----------------------------------------------------------------

    @classmethod
    def cli(cls, n, binary, *args):
        """(exit code, JSON or text) of a cli on host N"""
        cmd = "hostn_cli %d %s %s --json" % (n, binary, " ".join(shlex.quote(a) for a in args))
        p = sh(cmd)
        text = p.stdout.strip()
        try:
            doc = json.loads(text.splitlines()[-1]) if text else None
        except ValueError:
            doc = text
        return p.returncode, doc

    @classmethod
    def must(cls, n, binary, *args):
        rc, doc = cls.cli(n, binary, *args)
        assert rc == 0, "%s %s: %s" % (binary, " ".join(args), doc)
        return doc

    @classmethod
    def ip(cls, i):
        return cls.hosts[i][1]

    @classmethod
    def create_old_blocks(cls):
        n = cls.hosts[0][0]
        all3 = ",".join(ip for _, ip in cls.hosts)
        specs = [
            ("a", ["ha", "3", all3, "16MiB"]),
            ("b", ["ha", "2", "auth", "enable", "%s,%s" % (cls.ip(0), cls.ip(1)), "16MiB"]),
            ("c", ["ha", "1", "prealloc", "no", cls.ip(1), "16MiB"]),
            # io-timeout: the stub tcmu-runner gives no create_io_timeout capability
            ("d", ["ha", "3", "ring-buffer", "16", all3, "16MiB"]),
        ]
        for suffix, args in specs:
            name = cls.p + suffix
            cls.must(n, cls.old_cli, "--wait", "create", "%s/%s" % (cls.VOL, name), *args)
            cls.blocks.append(name)
        # what 0.5.33 brought: a moved prio path, a host in maintenance
        if tuple(int(x) for x in cls.version.split(".")) >= (0, 5, 33):
            cls.must(n, cls.old_cli, "modify", "%s/%sa" % (cls.VOL, cls.p), "prio-path", cls.ip(1))
            cls.must(n, cls.old_cli, "--wait", "hosts", cls.VOL, cls.ip(2), "maintenance", "start")
            cls.maintenance = cls.ip(2)

    def state(self):
        return {
            "configfs": {n: configfs(n) for n, _ in self.hosts},
            "metadata": metadata(self.BRICK),
            "tcmu-runner": tcmu_pid(),
        }

    def assertSame(self, before, after, when):
        if not self.strict:
            return
        for n, _ in self.hosts:
            self.assertEqual(diff(before["configfs"][n], after["configfs"][n]), [],
                             "%s: LIO of host %d changed" % (when, n))
        self.assertEqual(diff(before["metadata"], after["metadata"]), [],
                         "%s: the metadata on the volume changed" % when)
        self.assertEqual(before["tcmu-runner"], after["tcmu-runner"],
                         "%s: tcmu-runner was touched" % when)

    def assertNoLioChange(self, since, when):
        if not self.strict:
            return
        for n, _ in self.hosts:
            calls = lio_changes(n, since)
            self.assertEqual(calls, [], "%s: host %d changed LIO through targetcli" % (when, n))

    def iqns(self, state):
        """the targets in configfs of every host"""
        return {n: sorted({k.split("/")[2] for k in state["configfs"][n]
                           if k.startswith("target/iscsi/")})
                for n, _ in self.hosts}

    # -- the upgrade ------------------------------------------------------------

    def test_10_rolling_upgrade(self):
        n0 = self.hosts[0][0]
        before = self.state()
        # what is measured is there: the old release configured LIO through
        # targetcli (logged) on every host, every block has its target
        for n, _ in self.hosts:
            self.assertTrue(lio_changes(n, 0), "no targetcli call of host %d logged" % n)
        self.assertTrue(before["metadata"], "no metadata read from %s" % self.BRICK)
        self.assertTrue(before["tcmu-runner"], "no tcmu-runner")
        # the target of every block (its IQN ends with the GBID) is on the
        # hosts that export it, as the metadata says
        iqns = self.iqns(before)
        for b in self.blocks:
            info = self.must(n0, self.old_cli, "info", "%s/%s" % (self.VOL, b))
            on = set(info["EXPORTED ON"])
            for n, ip in self.hosts:
                has = any(i.endswith(info["GBID"]) for i in iqns[n])
                self.assertEqual(has, ip in on, "target of %s on host %d (%s)" % (b, n, ip))
        gbids = {b: self.must(n0, self.old_cli, "info", "%s/%s" % (self.VOL,b))["GBID"] for b in self.blocks}
        start = time.time()

        for i, (n, ip) in enumerate(self.hosts):
            p = sh("hostn_blockd_stop %d && hostn_start %d gluster-blockd" % (n, n))
            self.assertEqual(p.returncode, 0, p.stdout)
            # the new daemon starts, reads its state, collects its metrics
            time.sleep(6)
            when = "after %d of 3 hosts on this build" % (i + 1)
            after = self.state()
            self.assertSame(before, after, when)
            self.assertNoLioChange(start, when)
            if self.strict:
                self.assertEqual(self.iqns(before), self.iqns(after), when)

            # the new cli on an upgraded host, the old one on the others: same blocks
            for b in self.blocks:
                doc = self.must(n, "gluster-block", "info", "%s/%s" % (self.VOL,b))
                self.assertEqual(doc["GBID"], gbids[b], "%s: %s" % (when, b))

        # everything that only reads, with this build
        start = time.time()
        # (not 'volumes': it asks glusterd, which runs on host 1 of the stand only)
        for args in (["list", self.VOL], ["hosts", self.VOL], ["hosts", self.VOL, self.ip(1)],
                     ["hosts", self.VOL, "metrics"], ["status", self.VOL], ["version", self.VOL]):
            self.must(n0, "gluster-block", *args)
        for b in self.blocks:
            self.must(n0, "gluster-block", "info", "%s/%s" % (self.VOL,b))
        time.sleep(6)
        after = self.state()
        self.assertSame(before, after, "after reading with this build")
        self.assertNoLioChange(start, "reading with this build")

        if self.maintenance:
            hosts = {h["HOST"]: h for h in self.must(n0, "gluster-block", "hosts", self.VOL)["HOSTS"]}
            self.assertEqual(hosts[self.maintenance]["STATE"], "MAINTENANCE",
                             "the maintenance of the old release stays")

    # -- the new version manages the blocks of the old one ----------------------

    def test_20_operations(self):
        n0 = self.hosts[0][0]
        a, c, d = (self.p + s for s in "acd")

        self.must(n0, "gluster-block", "--wait", "modify", "%s/%s" % (self.VOL,a), "size", "32MiB")
        info = self.must(n0, "gluster-block", "info", "%s/%s" % (self.VOL,a))
        self.assertEqual(int(info["SIZE-BYTES"]), 32 * MIB)

        target = self.ip(0)
        self.must(n0, "gluster-block", "modify", "%s/%s" % (self.VOL,d), "prio-path", target)
        self.assertEqual(self.must(n0, "gluster-block", "info", "%s/%s" % (self.VOL,d))["PRIO-PATH"],
                         target)

        if self.maintenance:
            self.must(n0, "gluster-block", "--wait", "hosts", self.VOL, self.maintenance,
                      "maintenance", "stop")

        new = self.p + "new"
        self.must(n0, "gluster-block", "--wait", "create", "%s/%s" % (self.VOL,new), "ha", "3",
                  ",".join(ip for _, ip in self.hosts), "16MiB")
        self.blocks.append(new)

        self.must(n0, "gluster-block", "--wait", "delete", "%s/%s" % (self.VOL,c))
        self.blocks.remove(c)
        rc, _ = self.cli(n0, "gluster-block", "info", "%s/%s" % (self.VOL,c))
        self.assertNotEqual(rc, 0)


    # -- the checks catch a daemon that breaks the promise ------------------------

    def test_90_detects_a_breaking_start(self):
        if not self.strict:
            self.skipTest("a release of an older major version")
        n, _ = self.hosts[2]
        before = self.state()
        iqn = self.iqns(before)[n][0]
        bad = "/tmp/bad-blockd-%d" % n
        with open(bad, "w") as f:
            f.write("#!/bin/sh\n"
                    # gluster-block sets 0 when it creates the TPG
                    "echo '/iscsi/%s/tpg1 set attribute demo_mode_write_protect=1' | targetcli\n"
                    "exec gluster-blockd \"$@\"\n" % iqn)
        os.chmod(bad, 0o755)
        start = time.time()
        p = sh("hostn_blockd_stop %d && hostn_start %d %s" % (n, n, bad))
        self.assertEqual(p.returncode, 0, p.stdout)
        time.sleep(2)
        after = self.state()
        seen = "calls of host %d: %s; configfs changed: %s; iqn %s" % (
            n, lio_changes(n, start), diff(before["configfs"][n], after["configfs"][n]), iqn)
        with self.assertRaises(AssertionError, msg=seen):
            self.assertSame(before, after, "a breaking start")
        with self.assertRaises(AssertionError, msg=seen):
            self.assertNoLioChange(start, "a breaking start")
        sh("hostn_blockd_stop %d && hostn_start %d gluster-blockd" % (n, n))


# a test case per release, three hosts each
for i, tag in enumerate(release_tags()):
    name = "Upgrade_%s" % tag.replace(".", "_")
    globals()[name] = type(name, (UpgradeBase, unittest.TestCase),
                           {"TAG": tag, "FIRST": 20 + 3 * i,
                            "VOL": "uv%d" % (i + 1), "BRICK": "/bricks/uv%d-1" % (i + 1)})


if __name__ == "__main__":
    unittest.main()
