#
# Copyright (c) 2026 gluster-block contributors
# This file is part of gluster-block.
#
# This file is licensed to you under your choice of the GNU Lesser
# General Public License, version 3 or any later version (LGPLv3 or
# later), or the GNU General Public License, version 2 (GPLv2), in all
# cases as published by the Free Software Foundation.
#
"""A mixed cluster: hosts that run gluster-blockd of older releases next to
this one (setup.sh, GB_TEST_OLD, built from their tags). 0.5.33 is the
oldest release the plugin supports, 0.5.27 is older still. Through the API:
blocks on them work, what they lack is not offered (features of
/version?volume) and refused before anything changes, they show as
old-version where they can not answer.

Runs last: its blocks are on the volume of test_api.py and are deleted at
the end.
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from gbtest import HOSTS, api, check_api, cli, wait_operation  # noqa: E402

VOL = "rv"
OLD = dict(e.split("=", 1) for e in os.environ.get("OLD_HOSTS", "").split())
NEW = HOSTS[0]


def get(path, status=200, schema=None):
    code, doc, _ = api("GET", path)
    assert code == status, "%s: %s %s" % (path, code, doc)
    if schema:
        check_api(doc, schema)
    return doc


@unittest.skipUnless("v0.5.33" in OLD and "v0.5.27" in OLD,
                     "needs GB_TEST_OLD=\"v0.5.33 v0.5.27\"")
class MixedClusterTest(unittest.TestCase):

    @classmethod
    def tearDownClass(cls):
        for b in ("mx33", "mx27"):
            cli("--wait", "delete", "%s/%s" % (VOL, b))

    def features(self):
        return set(get("/api/v1/version?volume=%s" % VOL, schema="Version")["features"])

    def test_10_release_0_5_33(self):
        old = OLD["v0.5.33"]
        cli("--wait", "create", "%s/mx33" % VOL, "ha", "2", "%s,%s" % (NEW, old), "16MiB",
            check=True)

        v = get("/api/v1/version?volume=%s" % VOL, schema="Version")
        hosts = {h["host"]: h for h in v["volume"]["hosts"]}
        self.assertTrue(hosts[old]["version"].startswith("0.5.33"), hosts[old])
        self.assertNotIn("host_metrics", hosts[old]["capabilities"])
        # what 0.5.33 has stays offered, what it lacks is not
        self.assertIn("prio_path", v["features"])
        self.assertIn("host_maintenance", v["features"])
        self.assertNotIn("host_metrics", v["features"])

        # it reports its state, but has no metrics yet
        h = get("/api/v1/volumes/%s/hosts/%s" % (VOL, old), schema="HostDetail")
        self.assertEqual(h["daemon"], "up")
        m = get("/api/v1/volumes/%s/hosts/%s/metrics" % (VOL, old), schema="HostMetrics")
        self.assertEqual(m["daemon"], "old-version")
        self.assertEqual(m["samples"], [])

        # the prio path moves onto it and back
        code, b, _ = api("PATCH", "/api/v1/volumes/%s/blocks/mx33" % VOL, {"prio_path": old})
        self.assertEqual(code, 200, b)
        self.assertEqual(b["prio_path"], old)
        code, b, _ = api("PATCH", "/api/v1/volumes/%s/blocks/mx33" % VOL, {"prio_path": NEW})
        self.assertEqual(code, 200, b)

    def test_20_release_0_5_27(self):
        old = OLD["v0.5.27"]
        cli("--wait", "create", "%s/mx27" % VOL, "ha", "2", "%s,%s" % (NEW, old), "16MiB",
            check=True)

        f = self.features()
        for gone in ("prio_path", "rebalance", "host_maintenance", "host_metrics"):
            self.assertNotIn(gone, f)
        for kept in ("block_create", "block_delete", "block_resize"):
            self.assertIn(kept, f)

        # too old for the host status and the metrics: old-version, no failure
        hosts = {h["host"]: h for h in get("/api/v1/volumes/%s/hosts" % VOL,
                                           schema="HostList")["hosts"]}
        self.assertEqual(hosts[old]["daemon"], "old-version")
        m = get("/api/v1/volumes/%s/hosts/%s/metrics" % (VOL, old), schema="HostMetrics")
        self.assertEqual(m["daemon"], "old-version")

        # what it can not do is refused before anything changes
        before = get("/api/v1/volumes/%s/blocks/mx27" % VOL, schema="Block")
        target = old if before["prio_path"] != old else NEW
        code, doc, _ = api("PATCH", "/api/v1/volumes/%s/blocks/mx27" % VOL, {"prio_path": target})
        self.assertEqual(code, 409, doc)
        check_api(doc, "Error")
        self.assertEqual(doc["error"]["code"], "not_supported")
        self.assertIn(old, doc["error"]["message"])
        after = get("/api/v1/volumes/%s/blocks/mx27" % VOL, schema="Block")
        self.assertEqual(after["prio_path"], before["prio_path"])

        # what it can do works: resize
        code, doc, _ = api("PATCH", "/api/v1/volumes/%s/blocks/mx27" % VOL,
                           {"size_bytes": 32 << 20})
        self.assertEqual(code, 202, doc)
        status, op = wait_operation(VOL, doc["id"])
        self.assertEqual(op["state"], "succeeded", op)


if __name__ == "__main__":
    unittest.main()
