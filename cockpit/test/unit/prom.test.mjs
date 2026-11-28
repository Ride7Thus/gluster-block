// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// The numbers of the metrics tab: quantiles as Prometheus computes them,
// rates from two writes of the tcmu-runner file, counter resets. With
// GB_FIXTURES also on what the real gluster-block-apid answered.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { between, buckets, bucketsDelta, devices, interval, quantile, snapshot, sum } from "../../src/prom.js";

const S = (name, labels, value) => ({ name, labels, value });

function doc(t, reads, readBytes, le) {
    const d = { device: "b1", handler: "glfs" };
    return {
        sources: [{ name: "tcmu-runner", state: "ok", age_sec: 3, path: "/x" }],
        types: {},
        samples: [
            S("tcmu_metrics_timestamp_seconds", {}, t),
            S("tcmu_runner_info", { version: "1.6.3" }, 1),
            S("tcmu_commands_total", { ...d, op: "read", status: "ok" }, reads),
            S("tcmu_commands_total", { ...d, op: "read", status: "read_error" }, 2),
            S("tcmu_commands_total", { ...d, op: "write", status: "busy" }, 5),
            S("tcmu_bytes_total", { ...d, direction: "read" }, readBytes),
            S("tcmu_lock_state", { ...d, state: "write_locked" }, 1),
            S("tcmu_lock_state", { ...d, state: "unlocked" }, 0),
            S("tcmu_alua_access_state", { ...d, group: "glfs_tg_pt_gp_ao", state: "active_optimized" }, 1),
            S("tcmu_inflight_commands", d, 4),
            ...le.map(([b, n]) => S("tcmu_command_duration_seconds_bucket", { ...d, op: "read", le: b }, n)),
            S("tcmu_commands_total", { device: "b2", handler: "glfs", op: "read", status: "ok" }, 1),
        ],
    };
}

test("quantiles like histogram_quantile", () => {
    const bs = [[0.001, 50], [0.01, 90], [0.1, 100], [Infinity, 100]];
    assert.equal(quantile(0.5, bs), 0.001);
    assert.ok(Math.abs(quantile(0.7, bs) - 0.0055) < 1e-12);
    assert.ok(Math.abs(quantile(0.99, bs) - 0.091) < 1e-12);
    assert.equal(quantile(0.5, [[0.1, 0], [Infinity, 0]]), null);
    assert.equal(quantile(0.99, [[0.1, 5], [Infinity, 10]]), 0.1, "in +Inf: the highest finite bound");
    assert.equal(quantile(0.5, []), null);
});

test("bucket deltas, a reset uses the current ones", () => {
    assert.deepEqual(bucketsDelta([[1, 10], [Infinity, 12]], [[1, 4], [Infinity, 5]]), [[1, 6], [Infinity, 7]]);
    assert.deepEqual(bucketsDelta([[1, 3], [Infinity, 3]], [[1, 4], [Infinity, 5]]), [[1, 3], [Infinity, 3]]);
});

test("a snapshot per block, rates over the time of the file", () => {
    const a = snapshot(doc(1000, 100, 1 << 20, [["0.001", 80], ["0.01", 100], ["+Inf", 102]]));
    const b = snapshot(doc(1015, 400, 31 << 20, [["0.001", 300], ["0.01", 400], ["+Inf", 402]]));
    assert.deepEqual(devices(doc(0, 0, 0, []).samples), ["b1", "b2"]);
    assert.equal(a.version, "1.6.3");
    assert.equal(a.devices.b1.lock, "write_locked");
    assert.deepEqual(a.devices.b1.alua, [{ group: "glfs_tg_pt_gp_ao", state: "active_optimized" }]);
    assert.equal(a.devices.b1.ioErrors, 2, "read_error counts, busy does not");
    assert.deepEqual(a.devices.b1.statuses, { read_error: 2, busy: 5 });
    assert.equal(interval([a, b]), 15);

    const r = between(b, a, "b1");
    assert.equal(r.readIops, 20);
    assert.equal(r.readBps, 2 << 20);
    assert.equal(r.errorsPerSec, 0);
    assert.equal(r.inflight, 4);
    /* 300 reads of that time, 220 of them under 1 ms: the median is the 150th */
    assert.equal(r.latency.read.p50, 0.001 * (150 / 220));
    assert.equal(between(a, null, "b1").readIops, null, "one snapshot: no rate");
    assert.ok(between(a, null, "b1").latency.read.p99 > 0, "one snapshot: the latency since start");
    assert.equal(between(a, b, "b1").readIops, null, "a counter that went back is no rate");
    assert.equal(between(a, a, "nosuch"), null);
});

test("sum and buckets of nothing", () => {
    assert.equal(sum([], "x"), null);
    assert.deepEqual(buckets([], "x"), []);
    assert.equal(snapshot(null).t, null);
});

const fixtures = process.env.GB_FIXTURES;
test("on the metrics the real gluster-block-apid answered", { skip: !fixtures && "GB_FIXTURES not set" }, () => {
    const d = JSON.parse(fs.readFileSync(path.join(fixtures, "host-metrics.json"), "utf8"));
    const s = snapshot(d);
    assert.deepEqual(Object.keys(s.devices).sort(), ["b1", "b2"]);
    assert.equal(s.devices.b1.readOps, 1234);
    assert.equal(s.devices.b1.lock, "write_locked");
    assert.ok(s.blockd.version);
    const r = between(s, null, "b1");
    assert.ok(r.latency.read.p99 > 0);
});
