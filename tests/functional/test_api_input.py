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
"""Odd input to gluster-block-apid: bodies that are not (strict) JSON,
NUL characters, numbers out of range, odd paths, URL escapes, long URLs and
headers, odd methods, slow and many clients. The answer must be a clean 4xx
(or a closed connection for what is no HTTP), never a 5xx, a hang or a
crash; nothing may change on the cluster.

Requests that would change something go to the volume "fuzzvol", which
does not exist.
"""

import json
import os
import socket
import sys
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from gbtest import API_SOCKET, HOSTS, api, check_api, raw, record, request  # noqa: E402

BLOCKS = "/api/v1/volumes/fuzzvol/blocks"
MIB = 1024 * 1024


def create(**kw):
    body = {"name": "x", "size_bytes": MIB, "hosts": list(HOSTS)}
    body.update(kw)
    return body


class ApiInputTest(unittest.TestCase):

    def send(self, data, allowed=(400,), closed_ok=False, what=""):
        """closed_ok: what is no complete request may get no answer, the
        server closes it or keeps it until its idle timeout"""
        try:
            status, headers, body = raw(data, timeout=5 if closed_ok else 30)
        except socket.timeout:
            self.assertTrue(closed_ok, "%s: no answer within 30 s" % what)
            return None, None
        if status is None:
            self.assertTrue(closed_ok, "%s: connection closed without answer" % what)
            return None, None
        self.assertIn(status, allowed, "%s: %s %s" % (what, status, body[:300]))
        doc = None
        # HEAD answers have no body; error messages are ASCII JSON
        if headers.get("content-type") == "application/json" and \
                not data.startswith(b"HEAD"):
            body.decode("ascii")
            doc = json.loads(body)
            if status >= 400:
                check_api(doc, "Error")
        return status, doc

    def body(self, text, allowed=(400,), what="", ctype="application/json"):
        if isinstance(text, str):
            text = text.encode("utf-8", "surrogatepass")
        return self.send(request("POST", BLOCKS, text, {"Content-Type": ctype}),
                         allowed, what=what or repr(text[:60]))

    def tearDown(self):
        # whatever came before, the server still serves
        code, doc, _ = api("GET", "/healthz")
        self.assertEqual(code, 200, doc)

    # -- bodies ---------------------------------------------------------------

    def test_01_not_json(self):
        for text in ("{", "}", '{"name":}', "{'name': 'x'}", '{"name": "x",}',
                     '{"name": "x"} trailing', '{"a":1}{"b":2}', "[]", '"x"', "1",
                     "null", "true", " ", "\t\r\n", "{\"name\": NaN}",
                     "{\"name\": Infinity}", "{\"size_bytes\": 0x10}",
                     "{\"name\": \"x\" /* comment */}", "﻿{}"):
            self.body(text)
        status, doc = self.body('{"name": "x"} trailing')
        record("error-not-json", doc)

    def test_02_bytes(self):
        self.body(b'{"name": "\xff\xfe"}', allowed=(400,), what="invalid utf-8")
        self.body(b'{"name": "a\x00b"}', what="NUL byte")
        self.body(b'\x00' * 10, what="NULs")
        self.body(os.urandom(512), what="random bytes")

    def test_03_nesting_and_size(self):
        deep = "{\"a\":" * 50 + "1" + "}" * 50
        self.body(deep, what="deep nesting")
        self.body(json.dumps({"name": "x" * 60000}), what="long string")
        status, doc = self.body(json.dumps({"name": "x" * 70000}), allowed=(413,),
                                what="body over the limit")
        record("error-body-too-large", doc)

    def test_04_nul_in_strings(self):
        for body in (create(name="x\u0000;id"), create(hosts=[HOSTS[0] + "\u0000x"]),
                     create(storage="a\u0000b"), create(prealloc="full\u0000")):
            status, doc = self.body(json.dumps(body))
            self.assertEqual(doc["error"]["code"], "invalid_request")
        code, doc, _ = api("PATCH", "/api/v1/volumes/fuzzvol/blocks/x",
                           {"prio_path": HOSTS[0] + "\u0000"})
        self.assertEqual(code, 400, doc)

    def test_05_numbers(self):
        for size in (2 ** 63, 2 ** 64, 2 ** 70, -1, 0, 1.5, 1e3, 1e308, "16",
                     True, None, [1], {"v": 1}, 2 ** 60 + 1):
            self.body(json.dumps(create(size_bytes=size)), what="size %r" % (size,))
        for key, val in (("ha", 0), ("ha", 2 ** 40), ("ring_buffer_mb", 0),
                         ("ring_buffer_mb", 4096), ("block_size", 100),
                         ("block_size", 2 ** 33), ("io_timeout_sec", -5)):
            self.body(json.dumps(create(**{key: val})), what="%s %r" % (key, val))
        # in range but on a volume that does not exist: 404, not 400
        self.body(json.dumps(create(size_bytes=2 ** 60)), allowed=(404,))

    def test_06_shell_and_paths_in_fields(self):
        for body in (create(name="$(reboot)"), create(name="`id`"), create(name="a;b"),
                     create(name="../x"), create(name="x" * 255), create(name=""),
                     create(hosts=["$(id)"]), create(hosts=["10.0.0.1;id"]),
                     create(hosts=["10.0.0.1,10.0.0.2"]), create(hosts=[]),
                     create(hosts="10.0.0.1"), create(storage=".."), create(storage="."),
                     create(storage="../block-meta/x"), create(storage="a b"),
                     create(storage="$(id)")):
            status, doc = self.body(json.dumps(body), what=json.dumps(body)[:80])
            self.assertEqual(doc["error"]["code"], "invalid_request")

    def test_07_content_type(self):
        status, doc = self.body(json.dumps(create()), allowed=(415,), ctype="text/plain")
        record("error-media-type", doc)
        self.body(json.dumps(create()), allowed=(404,),
                  ctype="application/json; charset=utf-8")
        # no Content-Type at all is taken as JSON
        data = request("POST", BLOCKS, json.dumps(create()), {"Content-Type": None})
        self.send(data, allowed=(404,))

    def test_08_bad_content_length(self):
        body = json.dumps(create()).encode()
        # shorter than the body: the rest is the next (garbage) request
        data = request("POST", BLOCKS, body, {"Content-Length": "5"})
        self.send(data, allowed=(400,), closed_ok=True, what="short length")
        # longer than the body: the server waits, then gives up
        data = request("POST", BLOCKS, body, {"Content-Length": str(len(body) + 100)})
        self.send(data, allowed=(400, 408), closed_ok=True, what="long length")
        self.send(request("POST", BLOCKS, body, {"Content-Length": "-1"}),
                  allowed=(400, 413), closed_ok=True, what="negative length")
        self.send(request("POST", BLOCKS, body, {"Content-Length": "abc"}),
                  allowed=(400,), closed_ok=True, what="length not a number")
        chunked = (b"POST " + BLOCKS.encode() + b" HTTP/1.1\r\nHost: x\r\n"
                   b"Transfer-Encoding: chunked\r\nConnection: close\r\n"
                   b"Content-Type: application/json\r\n\r\nzz\r\ngarbage\r\n0\r\n\r\n")
        self.send(chunked, allowed=(400,), closed_ok=True, what="bad chunk")

    # -- paths and queries ----------------------------------------------------

    def test_10_escapes_in_paths(self):
        for path in ("/api/v1/volumes/rv%2Fblocks", "/api/v1/volumes/rv/blocks/b1%00x",
                     "/api/v1/volumes/%2e%2e", "/api/v1/volumes/../volumes",
                     "/api/v1/volumes/rv/blocks/..", "/api/v1/volumes/r%76",
                     "/api/v1/volumes/rv/hosts/10.0.0.1%3Bid",
                     "/api/v1/volumes/$(id)", "/api/v1/volumes/" + "v" * 300,
                     "/api/v1/volumes/rv/operations/not-a-uuid!"):
            status, doc = self.send(request("GET", path), allowed=(400, 404), what=path)
        # %-escapes are not decoded: no block named "b1%00x" may be deleted as "b1"
        before, _, _ = api("GET", "/api/v1/volumes/rv/blocks/b1")
        status, doc = self.send(request("DELETE", "/api/v1/volumes/rv/blocks/b1%00x"),
                                allowed=(400,))
        after, doc, _ = api("GET", "/api/v1/volumes/rv/blocks/b1")
        self.assertEqual(after, before, "b1 must be as it was")

    def test_11_odd_paths(self):
        for path in ("", "*", "api/v1", "//api//v1//volumes", "/api/v1/" + "a/" * 20,
                     "/api/v2/volumes", "/API/V1/VOLUMES", "/api/v1/volumes?",
                     "/api/v1/volumes#x", "http://localhost/api/v1/volumes"):
            self.send(request("GET", path or "/"), allowed=(200, 400, 404),
                      closed_ok=True, what=repr(path))

    def test_12_queries(self):
        for q in ("detail=1&detail=0", "detail", "detail=%00", "volume=rv%2Fx",
                  "volume=$(id)", "volume=" + "v" * 300, "refresh=1&" * 100, "=1", "&&&"):
            self.send(request("GET", "/api/v1/version?" + q if q.startswith("volume")
                              else "/api/v1/volumes/rv/blocks?" + q),
                      allowed=(200, 400), what=q)

    def test_14_version_of_missing_volume(self):
        # found by the fuzzer: gfapi answered ENOMEM, the API a 500
        code, doc, _ = api("GET", "/api/v1/version?volume=nosuchvol")
        self.assertEqual(code, 404, doc)
        self.assertEqual(doc["error"]["code"], "volume_not_found")

    def test_13_long_url_and_headers(self):
        self.send(request("GET", "/api/v1/volumes/" + "a" * 40000), allowed=(400, 404, 414),
                  closed_ok=True, what="long URL")
        self.send(request("GET", "/api/v1/version", headers={"X-Big": "b" * 40000}),
                  allowed=(400, 413, 431), closed_ok=True, what="long header")
        many = {"X-H%d" % i: "v" for i in range(2000)}
        self.send(request("GET", "/api/v1/version", headers=many),
                  allowed=(200, 400, 413, 431), closed_ok=True, what="many headers")

    # -- methods and protocol -------------------------------------------------

    def test_20_methods(self):
        for m in ("get", "HEAD", "OPTIONS", "TRACE", "PUT", "CONNECT", "FOO"):
            self.send(request(m, "/api/v1/volumes"), allowed=(400, 405, 501),
                      closed_ok=True, what=m)
        self.send(b"G@T /api/v1/volumes HTTP/1.1\r\nHost: x\r\n\r\n",
                  allowed=(400, 405, 501), closed_ok=True, what="bad method token")

    def test_21_protocol(self):
        status, doc = self.send(request("GET", "/api/v1/version", version="HTTP/1.0"),
                                allowed=(200,))
        for data in (b"\r\n\r\n", b"GET\r\n\r\n", b"GET /api/v1/version\r\n\r\n",
                     b"GET /api/v1/version HTTP/9.9\r\n\r\n",
                     b"GET /api/v1/version HTTP/1.1\r\n\r\n",          # no Host
                     b"GET /api/v1/version HTTP/1.1\nHost: x\n\n",      # bare LF
                     b"\x16\x03\x01\x02\x00\x01\x00",                    # a TLS hello
                     b"P\xa4ST /api/v1/x HTTP/1.1\r\nHost: x\r\n\r\n",   # no ASCII method
                     os.urandom(256)):
            # random bytes may well be a request for a path that is not there: 404
            self.send(data, allowed=(200, 400, 404, 405, 505), closed_ok=True,
                      what=repr(data[:30]))
        # the log quotes what clients sent: it stays one line per entry, ASCII
        time.sleep(0.5)
        with open("/var/log/gluster-block/gluster-block-apid.log", "rb") as f:
            log = f.read()
        self.assertTrue(all(b < 0x80 for b in log), "bytes that are no ASCII in the log")

    def test_22_slow_clients(self):
        # clients that send half a request and wait must not block the others
        slow = []
        for _ in range(10):
            s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            s.connect(API_SOCKET)
            s.sendall(b"GET /api/v1/version HTTP/1.1\r\nHost: x\r\nX-Slow: ")
            slow.append(s)
        try:
            start = time.time()
            code, doc, _ = api("GET", "/api/v1/volumes")
            self.assertEqual(code, 200, doc)
            self.assertLess(time.time() - start, 10)
        finally:
            for s in slow:
                s.close()

    def test_23_parallel_clients(self):
        results = []

        def one():
            try:
                results.append(api("GET", "/healthz")[0])
            except OSError as e:
                results.append(str(e))

        threads = [threading.Thread(target=one) for _ in range(40)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(60)
        # beyond the connection limit a client may be refused, never broken
        self.assertGreaterEqual(results.count(200), 30, results)

    def test_90_nothing_changed(self):
        code, doc, _ = api("GET", "/api/v1/volumes/fuzzvol")
        self.assertEqual(code, 404)
        code, doc, _ = api("GET", "/api/v1/volumes?refresh=1")
        self.assertNotIn("fuzzvol", [v["name"] for v in doc["volumes"]])


if __name__ == "__main__":
    unittest.main()
