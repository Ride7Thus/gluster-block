/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * The metrics of a host (GET .../hosts/<host>/metrics: the files of
 * tcmu-runner, gluster-blockd and LIO, parsed) as numbers per block. No
 * React here, the unit tests use it.
 *
 * tcmu-runner rewrites its file every metrics_interval seconds while the
 * page polls more often: a snapshot is taken per write of the file (its
 * tcmu_metrics_timestamp_seconds), rates come from two snapshots and that
 * time, never from the time of the polls.
 */

/* SCSI statuses the initiators see as I/O errors (tcmu-runner docs) */
export const IO_ERRORS = ["hardware_error", "read_error", "write_error", "timeout"];

function matches(labels, want) {
    for (const k in want) {
        if (labels[k] !== want[k])
            return false;
    }
    return true;
}

export function pick(samples, name, want = {}) {
    return (samples || []).filter(s => s.name === name && matches(s.labels || {}, want));
}

/* sum of the matching samples, null when there are none */
export function sum(samples, name, want = {}) {
    const found = pick(samples, name, want).filter(s => s.value !== null);
    return found.length ? found.reduce((n, s) => n + s.value, 0) : null;
}

/* the blocks tcmu-runner reports */
export function devices(samples) {
    const set = new Set();
    for (const s of samples || []) {
        if (s.name.startsWith("tcmu_") && s.labels?.device)
            set.add(s.labels.device);
    }
    return [...set].sort();
}

/* the cumulative buckets of a histogram, summed over the matching series: [[le, count]] */
export function buckets(samples, name, want = {}) {
    const by = new Map();
    for (const s of pick(samples, `${name}_bucket`, want)) {
        const le = s.labels.le === "+Inf" ? Infinity : Number(s.labels.le);
        if (!Number.isNaN(le) && s.value !== null)
            by.set(le, (by.get(le) || 0) + s.value);
    }
    return [...by.entries()].sort((a, b) => a[0] - b[0]);
}

/* @cur minus @prev bucket by bucket; @cur when there is no @prev or a counter went back */
export function bucketsDelta(cur, prev) {
    if (!prev || !prev.length)
        return cur;
    const before = new Map(prev);
    const out = cur.map(([le, n]) => [le, n - (before.get(le) || 0)]);
    return out.some(([, n]) => n < 0) ? cur : out;
}

/*
 * The @q quantile of cumulative buckets, interpolated inside the bucket as
 * Prometheus histogram_quantile() does; null without observations.
 */
export function quantile(q, bs) {
    if (!bs || !bs.length)
        return null;
    const total = bs[bs.length - 1][1];
    if (!(total > 0))
        return null;
    const rank = q * total;
    let lower = 0;
    let below = 0;
    for (const [le, n] of bs) {
        if (n >= rank) {
            if (le === Infinity)
                return lower;           /* the highest finite bound */
            if (n === below)
                return le;
            return lower + (le - lower) * (rank - below) / (n - below);
        }
        lower = le;
        below = n;
    }
    return lower;
}

/* the state of one block in one write of the file */
function deviceState(samples, device) {
    const d = { device };
    const w = { device };
    d.readOps = sum(samples, "tcmu_commands_total", { ...w, op: "read" });
    d.writeOps = sum(samples, "tcmu_commands_total", { ...w, op: "write" });
    d.commands = sum(samples, "tcmu_commands_total", w);
    d.readBytes = sum(samples, "tcmu_bytes_total", { ...w, direction: "read" });
    d.writeBytes = sum(samples, "tcmu_bytes_total", { ...w, direction: "write" });
    d.ioErrors = IO_ERRORS.reduce((n, st) => n + (sum(samples, "tcmu_commands_total", { ...w, status: st }) || 0), 0);
    d.statuses = {};
    for (const s of pick(samples, "tcmu_commands_total", w)) {
        if (s.labels.status !== "ok")
            d.statuses[s.labels.status] = (d.statuses[s.labels.status] || 0) + (s.value || 0);
    }
    d.inflight = sum(samples, "tcmu_inflight_commands", w);
    d.recovery = sum(samples, "tcmu_in_recovery", w);
    d.size = sum(samples, "tcmu_device_size_bytes", w);
    d.lock = pick(samples, "tcmu_lock_state", w).find(s => s.value === 1)?.labels.state || null;
    d.alua = pick(samples, "tcmu_alua_access_state", w).filter(s => s.value === 1)
            .map(s => ({ group: s.labels.group, state: s.labels.state }));
    d.timedOut = sum(samples, "tcmu_cmd_timed_out_total", w);
    d.connLost = sum(samples, "tcmu_conn_lost_total", w);
    d.lockLost = sum(samples, "tcmu_lock_lost_total", w);
    d.glfsErrors = pick(samples, "tcmu_glfs_errors_total", w)
            .map(s => ({ op: s.labels.op, errno: s.labels.errno, value: s.value || 0 }));
    d.latency = {
        read: buckets(samples, "tcmu_command_duration_seconds", { ...w, op: "read" }),
        write: buckets(samples, "tcmu_command_duration_seconds", { ...w, op: "write" }),
    };
    return d;
}

/*
 * One snapshot of a host: @doc is the answer of the API, @now (seconds)
 * when it came. t: when tcmu-runner wrote the file, null without it.
 */
export function snapshot(doc, now = Date.now() / 1000) {
    const samples = doc?.samples || [];
    const src = Object.fromEntries((doc?.sources || []).map(s => [s.name, s]));
    let t = sum(samples, "tcmu_metrics_timestamp_seconds");
    if (t === null && src["tcmu-runner"]?.state === "ok" && src["tcmu-runner"].age_sec !== null)
        t = Math.round(now - src["tcmu-runner"].age_sec);
    const devs = {};
    for (const name of devices(samples))
        devs[name] = deviceState(samples, name);
    return {
        t,
        version: pick(samples, "tcmu_runner_info")[0]?.labels.version || null,
        devices: devs,
        blockd: {
            version: pick(samples, "gluster_block_info")[0]?.labels.version || null,
            requestsFailed: sum(samples, "gluster_block_requests_total", { result: "fail" }),
            requests: sum(samples, "gluster_block_requests_total"),
            running: sum(samples, "gluster_block_operations_running"),
            targetcliFailed: sum(samples, "gluster_block_targetcli_runs_total", { result: "fail" }),
            services: pick(samples, "gluster_block_service_up")
                    .map(s => ({ service: s.labels.service, up: s.value === 1 })),
        },
    };
}

function rate(cur, prev, dt) {
    if (cur === null || prev === null || cur < prev)
        return null;            /* no counter, or tcmu-runner restarted */
    return (cur - prev) / dt;
}

/*
 * What a block did between two snapshots: per second rates, and the
 * latency quantiles of the commands of that time (all of them without
 * @prev). Seconds and bytes; null where a number is unknown.
 */
export function between(cur, prev, device) {
    const c = cur?.devices?.[device];
    if (!c)
        return null;
    const p = prev?.devices?.[device];
    const dt = p && cur.t !== null && prev.t !== null ? cur.t - prev.t : 0;
    const r = (k) => (dt > 0 ? rate(c[k], p[k], dt) : null);
    const lat = op => {
        const d = bucketsDelta(c.latency[op], dt > 0 ? p.latency[op] : null);
        return { p50: quantile(0.5, d), p99: quantile(0.99, d) };
    };
    return {
        readIops: r("readOps"),
        writeIops: r("writeOps"),
        readBps: r("readBytes"),
        writeBps: r("writeBytes"),
        errorsPerSec: r("ioErrors"),
        latency: { read: lat("read"), write: lat("write") },
        inflight: c.inflight,
        recovery: c.recovery,
        lock: c.lock,
        alua: c.alua,
    };
}

/* metrics_interval of tcmu-runner as two snapshots show it, null if unknown */
export function interval(history) {
    const n = history?.length || 0;
    return n >= 2 && history[n - 1].t !== null && history[n - 2].t !== null ? history[n - 1].t - history[n - 2].t : null;
}
