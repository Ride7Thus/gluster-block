//
// Copyright (c) 2026 gluster-block contributors
// This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
//
// Data of the mock gluster-block-apid: answers of API v1 for scenarios of
// a cluster, for the manual UI review (make dev, make devel-container) and
// the screenshots. test/unit/contract.test.mjs checks every answer against
// docs/api/openapi.yaml, so the mock can not drift away from the contract.

export const SCENARIOS = {
    healthy: "3 hosts, a few blocks, a create in progress",
    big: "8 hosts, 500 blocks",
    wide: "5 hosts, blocks on up to 5 hosts, several initiators",
    "host-down": "a host does not answer",
    maintenance: "a host enters maintenance",
    "mixed-versions": "a host runs an old gluster-blockd",
    errors: "the daemon fails on some requests",
    slow: "answers take 2-5 seconds",
    "apid-down": "gluster-block-apid does not run",
};

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const VERSION = "0.5.34";
const CAPS = ["create", "create_ha", "create_prealloc", "create_auth", "delete", "delete_force",
              "modify", "modify_auth", "json", "replace", "modify_size", "create_ring_buffer",
              "create_load_balance", "modify_prio", "host_maintenance", "host_metrics"];
/* mixed-versions: a host of 0.5.27, without what came later */
const OLD_CAPS = CAPS.filter(c => !["modify_prio", "host_maintenance", "host_metrics"].includes(c));
const FEATURES = {
    volumes: [], block_create: ["create"], block_delete: ["delete"], async_delete: ["delete"],
    block_resize: ["modify_size"], block_auth: ["create_auth", "modify_auth"],
    prio_path: ["modify_prio"], rebalance: ["modify_prio"],
    host_maintenance: ["host_maintenance", "modify_prio"],
    host_metrics: ["host_metrics"],
};

/* the same pseudo random numbers every time */
function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

function uuid(r) {
    const h = n => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join("");
    return `${h(8)}-${h(4)}-4${h(3)}-a${h(3)}-${h(12)}`;
}

/*
 * The cluster of a scenario: hosts, volumes, blocks, operations; with
 * @changes (newChanges(), write()) what the plugin changed laid over it.
 */
export function cluster(name, now = Math.floor(Date.now() / 1000), started = now - 20, changes = null) {
    const r = rng(42);
    const nhosts = name === "big" ? 8 : name === "wide" ? 5 : 3;
    const hosts = Array.from({ length: nhosts }, (_, i) => ({
        host: `192.168.10.${11 + i}`,
        daemon: "up",
        version: VERSION,
        caps: CAPS,
        maintenance: "active",
        tcmu: "running",
    }));
    if (name === "host-down")
        Object.assign(hosts[2], { daemon: "unreachable", version: null, tcmu: null });
    if (name === "mixed-versions")
        Object.assign(hosts[2], { daemon: "old-version", version: "0.5.27", caps: OLD_CAPS });
    /* one host in maintenance (TPGs disabled), another one entering it */
    if (name === "maintenance") {
        hosts[1].maintenance = "maintenance";
        hosts[2].maintenance = "entering";
    }

    const nblocks = name === "big" ? 500 : 6;
    const blocks = [];
    for (let i = 0; i < nblocks; i++) {
        const ha = name === "big" ? 3 : name === "wide" ? [5, 4, 3, 5, 2, 1][i] : [3, 3, 2, 3, 1, 2][i];
        /* the initiators logged in to the block: a shared disk of a VM cluster has several */
        const ninit = name === "wide" ? [3, 2, 1, 4, 1, 0][i % 6] : [1, 1, 1, 1, 0, 1][i % 6];
        /* blocks with one or two hosts have the first host, which never goes
         * into maintenance: the daemon refuses to take a block's last path */
        const first = (i * ha) % nhosts;
        const bh = ha === 1 ? [hosts[0].host]
            : ha === 2 ? [hosts[0].host, hosts[1 + (i % (nhosts - 1))].host]
                : Array.from({ length: ha }, (_, k) => hosts[(first + k) % nhosts].host);
        const gbid = uuid(r);
        /* the prio path is never on a host in maintenance or entering it:
         * maintenance start moves it away first */
        const prioCandidates = bh.filter(h => hosts.find(x => x.host === h).maintenance === "active");
        blocks.push({
            name: name === "big" ? `vm-disk-${String(i + 1).padStart(3, "0")}` : ["db-data", "db-log", "web", "backup", "scratch", "iso"][i],
            gbid,
            size: [10 * GIB, 2 * GIB, 50 * GIB, 1024 * GIB, 512 * MIB, 4 * GIB][i % 6],
            hosts: bh,
            prio: prioCandidates.length ? prioCandidates[i % prioCandidates.length] : bh[0],
            auth: i % 4 === 1,
            prealloc: i % 5 === 4 ? "no" : "full",
            failed: [],
            initiators: Array.from({ length: ninit }, (_, k) => `iqn.1994-05.com.redhat:client${k + 1}`),
        });
    }
    if (name === "host-down") {
        /* blocks whose prio path is on the dead host */
        for (const b of blocks)
            if (b.hosts.includes(hosts[2].host) && b.name === "web")
                b.failed.push(hosts[2].host);
    }

    const ops = { current: null, last: null };
    const total = 64 * GIB;
    const done = Math.min(total, Math.floor(total * (now - started) / 60));
    if ((name === "healthy" || name === "big") && done < total) {
        ops.current = {
            id: "6f1d2c3b-4a59-4e68-a7b6-c5d4e3f2a1b0", volume: "vmstore", operation: "create", block: "new-disk",
            gbid: uuid(r), node: hosts[0].host, state: "running", phase: "allocating storage",
            size_bytes: total, allocated: `${Math.round(done / GIB)} GiB of 64 GiB`,
            step: { name: "allocating space", done, total, percent: Math.floor(100 * done / total),
                    remaining_sec: Math.max(1, 60 - (now - started)) },
            started_at: started, updated_at: now, finished_at: null, error: null,
        };
    }
    /*
     * the start of the maintenance of hosts[2] waits for idle I/O for 90 s
     * after the mock started, then fails: the host stays entering
     */
    const maintStart = {
        id: "0b1c2d3e-4f50-4617-a829-3a4b5c6d7e8f", volume: "vmstore", operation: "maintenance-start", block: "",
        gbid: "", node: hosts[0].host, state: "running", phase: "waiting for idle I/O",
        size_bytes: null, allocated: null, step: null,
        started_at: started - 35, updated_at: now, finished_at: null, error: null,
    };
    const maintRunning = name === "maintenance" && now - started < 90;
    if (maintRunning)
        ops.current = maintStart;
    ops.last = {
        id: "9a8b7c6d-5e4f-4321-8fed-cba987654321", volume: "vmstore", operation: "modify-size", block: blocks[0].name,
        gbid: blocks[0].gbid, node: hosts[0].host, state: "succeeded", phase: "done",
        size_bytes: blocks[0].size, allocated: null, step: null,
        started_at: now - 3600, updated_at: now - 3590, finished_at: now - 3590, error: null,
    };

    if (name === "maintenance" && !maintRunning) {
        const end = started + 90;
        ops.last = {
            ...maintStart, state: "failed", phase: "waiting for idle I/O", updated_at: end, finished_at: end,
            error: { errno: 16, message: `the initiators still do I/O through the LUNs of ${hosts[2].host} ` +
                     "after 120 s, its TPGs stay enabled and the host stays ENTERING; stop that I/O (or check " +
                     "multipath on the initiators) and run maintenance start again, or use 'force'" },
        };
    }

    /* preallocated blocks take their whole size; "big" fills the volume up */
    const used = blocks.reduce((n, b) => n + (b.prealloc === "full" ? b.size : Math.floor(b.size / 10)), 0);
    const vmSize = name === "big" ? Math.ceil(used / 0.9 / (1024 * GIB)) * 1024 * GIB : 4 * 1024 * GIB;
    /* "wide": vmstore is dispersed over its 5 hosts, thin blocks there need a confirmation */
    const wide = name === "wide";
    const volumes = [
        { name: "vmstore", type: wide ? "disperse" : "replicate", status: "started",
          brick_count: wide ? "1 x (4 + 1) = 5" : "1 x 3 = 3",
          bricks: hosts.slice(0, wide ? 5 : 3).map(h => ({ host: h.host, path: "/bricks/vmstore", arbiter: false })),
          block_hosting: true, blocks: blocks.length,
          size_bytes: vmSize, used_bytes: used, free_bytes: vmSize - used, error: null },
        { name: "ec-archive", type: "disperse", status: "started", brick_count: "1 x (2 + 1) = 3",
          bricks: hosts.slice(0, 3).map(h => ({ host: h.host, path: "/bricks/ec", arbiter: false })),
          block_hosting: false, blocks: null,
          size_bytes: 8 * 1024 * GIB, used_bytes: 300 * GIB, free_bytes: 8 * 1024 * GIB - 300 * GIB, error: null },
        { name: "logs", type: "distribute", status: "stopped", brick_count: "1",
          bricks: [{ host: hosts[0].host, path: "/bricks/logs", arbiter: false }],
          block_hosting: null, blocks: null, size_bytes: null, used_bytes: null, free_bytes: null, error: null },
    ];

    const c = { name, hosts, blocks, ops, volumes, now, started };
    if (changes)
        apply(c, changes);
    return c;
}

/* ------------------------------------------------------------------------
 * changes of the plugin: create, resize and delete run as operations in
 * time, like the daemon does them, and change the cluster when they end
 * ------------------------------------------------------------------------ */

export function newChanges() {
    return { ops: [], next: 1 };
}

/* seconds an operation of the mock takes */
const DURATION = { create: 20, "create-thin": 4, "modify-size": 12, delete: 6 };

function opJson(c, o) {
    const end = o.started + o.duration;
    const running = c.now < end;
    const part = Math.max(0, Math.min(1, (c.now - o.started) / o.duration));
    const done = Math.floor(part * o.total);
    return {
        id: o.id, volume: "vmstore", operation: o.operation, block: o.block || "", gbid: o.gbid || "",
        node: c.hosts[0].host, state: running ? "running" : "succeeded", phase: running ? o.phase : "done",
        size_bytes: o.size_bytes ?? null,
        allocated: o.bytes ? `${Math.round(done / GIB)} GiB of ${Math.round(o.total / GIB)} GiB` : null,
        step: running ? { name: o.step, done, total: o.total, percent: Math.floor(100 * part),
                          remaining_sec: Math.max(1, end - c.now) } : null,
        started_at: o.started, updated_at: running ? c.now : end, finished_at: running ? null : end, error: null,
    };
}

/* a host that may take prio paths: it answers and is not in maintenance */
function eligible(c, addr) {
    const h = c.hosts.find(x => x.host === addr);
    return Boolean(h && h.daemon !== "unreachable" && h.maintenance === "active");
}

function moveAll(c, moves) {
    for (const m of moves) {
        const b = c.blocks.find(x => x.name === m.name);
        if (b)
            b.prio = m.to;
    }
}

/*
 * The moves of a rebalance, as gluster-blockd plans them: prio paths off
 * hosts that do not answer or are in maintenance first, then level them,
 * a block only to one of its own hosts.
 */
export function rebalancePlan(c) {
    const count = {};
    for (const h of c.hosts)
        if (eligible(c, h.host))
            count[h.host] = 0;
    const prio = {};
    for (const b of c.blocks) {
        prio[b.name] = b.prio;
        if (b.prio in count)
            count[b.prio]++;
    }
    const moves = [];
    const fewest = hosts => hosts.reduce((a, h) => (count[h] < count[a] ? h : a));
    const move = (b, to) => {
        moves.push({ name: b.name, from: prio[b.name], to });
        if (prio[b.name] in count)
            count[prio[b.name]]--;
        count[to]++;
        prio[b.name] = to;
    };
    for (const b of c.blocks) {
        const cands = b.hosts.filter(h => h in count);
        if (!(prio[b.name] in count) && cands.length)
            move(b, fewest(cands));
    }
    for (let changed = true; changed;) {
        changed = false;
        for (const b of c.blocks) {
            const from = prio[b.name];
            const cands = b.hosts.filter(h => h in count && count[h] <= count[from] - 2);
            if (from in count && cands.length) {
                move(b, fewest(cands));
                changed = true;
            }
        }
    }
    return { moves, prio_paths: count };
}

function apply(c, changes) {
    const hostOf = addr => c.hosts.find(h => h.host === addr);
    for (const o of changes.ops) {
        const running = c.now < o.started + o.duration;
        const i = c.blocks.findIndex(b => b.name === o.block);
        if (o.operation === "prio-path") {
            /* at once, no long operation */
            if (i >= 0)
                c.blocks[i].prio = o.host;
            continue;
        }
        if (o.operation === "create" && i < 0) {
            c.blocks.push({ ...o.spec, createState: running ? "in_progress" : "done" });
        } else if (o.operation === "modify-size" && !running && i >= 0) {
            c.blocks[i].size = o.size_bytes;
        } else if (o.operation === "delete" && !running && i >= 0) {
            c.blocks.splice(i, 1);
        } else if (o.operation === "rebalance" && !running) {
            moveAll(c, o.moves);
        } else if (o.operation === "maintenance-start") {
            /* the prio paths move first, then the wait for idle I/O */
            moveAll(c, o.moves);
            if (hostOf(o.host))
                hostOf(o.host).maintenance = running ? "entering" : "maintenance";
        } else if (o.operation === "maintenance-stop") {
            if (hostOf(o.host))
                hostOf(o.host).maintenance = running ? "leaving" : "active";
            if (!running && o.rebalance)
                moveAll(c, rebalancePlan(c).moves);
        }
        if (running)
            c.ops.current = opJson(c, o);
        else
            c.ops.last = opJson(c, o);
    }
    const vm = c.volumes[0];
    vm.blocks = c.blocks.length;
    vm.used_bytes = c.blocks.reduce((n, b) => n + (b.prealloc === "full" ? b.size : Math.floor(b.size / 10)), 0);
    vm.free_bytes = Math.max(0, vm.size_bytes - vm.used_bytes);
}

/* MB through a path after @t seconds: grows all the time, at a varying rate */
function grow(t, rate, amp, period) {
    return Math.floor(rate * t + amp * Math.sin(t / period));
}

/* ------------------------------------------------------------------------
 * answers of API v1
 * ------------------------------------------------------------------------ */

const err = (status, code, message, errno) =>
    ({ status, body: { error: errno ? { code, message, errno } : { code, message } } });
const ok = body => ({ status: 200, body });

function features(caps) {
    return Object.entries(FEATURES).filter(([, need]) => need.every(c => caps.includes(c))).map(([f]) => f);
}

function blockJson(c, b) {
    return {
        name: b.name, volume: "vmstore", gbid: b.gbid,
        iqn: `iqn.2016-12.org.gluster-block:${b.gbid}`,
        size_bytes: b.size, ha: b.hosts.length, prio_path: b.prio,
        hosts: b.hosts.map(h => ({ host: h, state: b.failed.includes(h) ? "CONFIGFAIL" : "CONFIGSUCCESS",
                                   exported: !b.failed.includes(h) })),
        exported_on: b.hosts.filter(h => !b.failed.includes(h)),
        failed_on: b.failed,
        resize_failed_on: [],
        portals: b.hosts.filter(h => !b.failed.includes(h)).map(h => `${h}:3260`),
        io_timeout_sec: null, ring_buffer_mb: null, block_size: null,
        prealloc: b.prealloc, create_state: b.createState || "done",
        auth: { enabled: b.auth, username: b.auth ? b.gbid : null },
    };
}

/* buckets of tcmu_command_duration_seconds and the share of commands under each */
const LAT_BUCKETS = ["0.0001", "0.0005", "0.001", "0.005", "0.01", "0.05", "0.1", "0.5", "1", "5", "30", "+Inf"];
const LAT_SHARE = [0, 0.04, 0.35, 0.82, 0.93, 0.985, 0.996, 0.999, 1, 1, 1, 1];

/*
 * GET .../hosts/<host>/metrics: what tcmu-runner (written every 5 s here),
 * gluster-blockd and LIO of the host report about the blocks of the volume
 */
function hostMetricsJson(c, h) {
    const base = { volume: "vmstore", host: h.host, types: {}, samples: [], sources: [] };
    if (h.daemon === "unreachable")
        return { ...base, daemon: "unreachable", error: "connection timed out after 3s" };
    if (h.daemon === "old-version")
        return { ...base, daemon: "old-version", error: "gluster-blockd is too old to report its metrics" };

    const t = Math.floor(c.now / 5) * 5;
    const age = c.now - t;
    const up = t - c.started + 600;      /* tcmu-runner runs longer than the page */
    const samples = [];
    const types = {};
    const add = (name, type, labels, value) => {
        types[name.replace(/_(bucket|sum|count)$/, "")] = type;
        samples.push({ name, labels, value });
    };
    const dir = "/var/lib/node_exporter/textfile_collector";
    const deadHost = c.hosts.find(x => x.daemon === "unreachable")?.host;

    add("tcmu_runner_info", "gauge", { version: "1.6.3" }, 1);
    add("tcmu_metrics_timestamp_seconds", "gauge", {}, t);
    const mine = c.blocks.filter(b => b.hosts.includes(h.host));
    add("tcmu_devices", "gauge", {}, mine.length);
    mine.forEach((b, i) => {
        const d = { device: b.name, handler: "glfs" };
        const prio = b.prio === h.host && h.maintenance === "active";
        /* commands through this path: I/O only on the prio path, the path checker everywhere */
        const reads = prio ? 50000 + 7000 * i + grow(up, 300 + 40 * i, 900, 25) : 0;
        const writes = prio ? 20000 + 3000 * i + grow(up, 120 + 15 * i, 400, 31) : 0;
        const tur = Math.floor(up / 5);
        add("tcmu_device_info", "gauge", { ...d, hba: `user_${i + 1}` }, 1);
        add("tcmu_device_size_bytes", "gauge", d, b.size);
        for (const st of ["unknown", "unlocked", "read_locking", "read_locked", "write_locking", "write_locked"])
            add("tcmu_lock_state", "gauge", { ...d, state: st }, st === (prio ? "write_locked" : "unlocked") ? 1 : 0);
        add("tcmu_in_recovery", "gauge", d, 0);
        add("tcmu_inflight_commands", "gauge", d, prio ? Math.round(3 + 2 * Math.sin(up / 7 + i)) : 0);
        add("tcmu_alua_access_state", "gauge", { ...d, group: "glfs_tg_pt_gp_ao", state: "active_optimized" }, 1);
        add("tcmu_alua_access_state", "gauge", { ...d, group: "glfs_tg_pt_gp_ano", state: "active_nonoptimized" }, 1);
        add("tcmu_commands_total", "counter", { ...d, op: "read", status: "ok" }, reads);
        add("tcmu_commands_total", "counter", { ...d, op: "write", status: "ok" }, writes);
        add("tcmu_commands_total", "counter", { ...d, op: "other", status: "ok" }, tur);
        add("tcmu_bytes_total", "counter", { ...d, direction: "read" }, reads * 65536);
        add("tcmu_bytes_total", "counter", { ...d, direction: "write" }, writes * 65536);
        for (const [op, n] of [["read", reads], ["write", writes]]) {
            /* writes are a bit slower: their share lags one bucket */
            const share = op === "read" ? LAT_SHARE : [0, ...LAT_SHARE.slice(0, -2), 1];
            LAT_BUCKETS.forEach((le, k) =>
                add("tcmu_command_duration_seconds_bucket", "histogram", { ...d, op, le }, Math.floor(n * share[k])));
            add("tcmu_command_duration_seconds_sum", "histogram", { ...d, op }, n * 0.0021);
            add("tcmu_command_duration_seconds_count", "histogram", { ...d, op }, n);
        }
        add("tcmu_cmd_timed_out_total", "counter", d, 0);
        add("tcmu_lock_lost_total", "counter", d, 0);
        /* a host of the block went away: the others lost their connection to it and saw errors */
        const hit = deadHost && b.hosts.includes(deadHost) && prio;
        add("tcmu_conn_lost_total", "counter", d, hit ? 1 : 0);
        if (hit) {
            add("tcmu_commands_total", "counter", { ...d, op: "read", status: "timeout" }, 3);
            add("tcmu_commands_total", "counter", { ...d, op: "write", status: "busy" }, 41);
            add("tcmu_glfs_errors_total", "counter", { ...d, op: "read", errno: "ENOTCONN" }, 7);
            add("tcmu_glfs_errors_total", "counter", { ...d, op: "flush", errno: "ETIMEDOUT" }, 2);
        }
    });

    /* gluster-blockd of the host, not in "big": its metrics are off there */
    const blockd = c.name !== "big";
    if (blockd) {
        add("gluster_block_info", "gauge", { version: h.version || VERSION }, 1);
        add("gluster_block_requests_total", "counter", { op: "create", source: "cli", result: "ok" }, 12);
        add("gluster_block_requests_total", "counter", { op: "create", source: "cli", result: "fail" }, 1);
        add("gluster_block_operations_running", "gauge", { op: "create" }, c.ops.current ? 1 : 0);
        add("gluster_block_targetcli_runs_total", "counter", { result: "ok" }, 40);
        for (const s of ["tcmu-runner", "gluster-block-target", "glusterd", "rpcbind"])
            add("gluster_block_service_up", "gauge", { service: s }, 1);
    }

    return {
        ...base, daemon: "up", error: null, types, samples,
        sources: [
            { name: "tcmu-runner", state: "ok", age_sec: age, path: `${dir}/tcmu_runner.prom` },
            blockd ? { name: "gluster-blockd", state: "ok", age_sec: age + 2, path: `${dir}/gluster_block.prom` }
                : { name: "gluster-blockd", state: "off", age_sec: null, path: null },
            c.name === "healthy" ? { name: "lio", state: "ok", age_sec: age + 1, path: `${dir}/lio.prom` }
                : { name: "lio", state: "absent", age_sec: null, path: `${dir}/lio.prom` },
        ],
    };
}

function hostJson(c, h, detail) {
    const mine = c.blocks.filter(b => b.hosts.includes(h.host));
    const up = h.daemon === "up";
    const problems = [];
    if (h.daemon === "unreachable")
        problems.push("gluster-blockd unreachable (No route to host)");
    if (h.daemon === "old-version")
        problems.push("gluster-blockd is too old to report the host status");
    const prio = mine.filter(b => b.prio === h.host && h.maintenance !== "entering").length;
    /* in maintenance the TPGs of the host are disabled */
    const enabled = up && h.maintenance !== "maintenance";
    const out = {
        host: h.host, daemon: h.daemon, version: up ? h.version : null,
        tcmu_runner: up ? h.tcmu : null, target_service: up ? "active" : null,
        maintenance: h.maintenance,
        blocks: mine.length, loaded: up ? mine.length : null, tpg_enabled: up ? (enabled ? mine.length : 0) : null,
        prio_paths: prio, problems,
    };
    if (detail) {
        out.volume = "vmstore";
        out.block_states = mine.map((b, i) => ({
            name: b.name, gbid: b.gbid, meta_state: b.failed.includes(h.host) ? "CONFIGFAIL" : "CONFIGSUCCESS",
            prio: b.prio === h.host, reported: up,
            backstore_loaded: up ? true : null, tpg: up ? b.hosts.indexOf(h.host) + 1 : null,
            tpg_enabled: up ? enabled : null, alua: up ? (b.prio === h.host ? "ao" : "ano") : null,
            scsi_cmds: up ? 1000 + 137 * i + (b.prio === h.host ? grow(c.now - c.started, 300 + 40 * i, 2000, 30) : 0) : null,
            /* the prio path carries the I/O; it keeps growing, so the plugin sees a throughput */
            read_mb: up ? (b.prio === h.host ? 4000 + 900 * i + grow(c.now - c.started, 40 + 5 * i, 300, 40) : 30 * i) : null,
            write_mb: up ? (b.prio === h.host ? 1500 + 400 * i + grow(c.now - c.started, 15 + 2 * i, 100, 25) : 10 * i) : null,
            /* multipath: every initiator logs in through each enabled path */
            sessions: enabled && !b.failed.includes(h.host) ? b.initiators : [],
            problem: b.failed.includes(h.host) ? "the metadata reports CONFIGFAIL" : null,
        }));
    }
    return out;
}

/* the answer of the mock to GET @path ([segments], {query}) in scenario @c */
export function answer(c, segs, query = {}) {
    const vol = segs[2];
    const hostOf = name => c.hosts.find(h => h.host === name);
    const index = { api_version: "1.3", apid_version: VERSION };

    if (segs.length === 0)
        return ok(index);
    if (segs[0] === "healthz")
        return c.name === "errors" ? err(503, "daemon_unavailable", "gluster-blockd does not answer: Connection failed")
            : ok({ status: "ok" });
    if (segs[0] !== "api" || segs[1] !== "v1")
        return err(404, "not_found", "no such resource");
    const s = segs.slice(2);

    if (s.length === 1 && s[0] === "version") {
        const v = { ...index, daemon: { version: VERSION, cli_rpc_rev: 17, capabilities: CAPS }, features: features(CAPS) };
        if (query.volume) {
            if (!c.volumes.some(x => x.name === query.volume))
                return err(404, "volume_not_found", `gluster volume ${query.volume} does not exist`, 2);
            const answering = c.hosts.filter(h => h.daemon !== "unreachable");
            const common = CAPS.filter(cap => answering.every(h => h.caps.includes(cap)));
            v.volume = {
                name: query.volume,
                hosts: c.hosts.map(h => ({
                    host: h.host, daemon: h.daemon, version: h.version,
                    capabilities: h.daemon === "unreachable" ? [] : h.caps,
                    error: h.daemon === "unreachable" ? "can not connect: No route to host" : null,
                })),
                capabilities: common,
            };
            v.features = features(common);
        }
        return ok(v);
    }
    if (s[0] !== "volumes")
        return err(404, "not_found", "no such resource");
    if (s.length === 1)
        return ok({ volumes: c.volumes });

    const v = c.volumes.find(x => x.name === s[1]);
    if (!v)
        return err(404, "volume_not_found", `gluster volume ${s[1]} does not exist`, 2);
    if (s.length === 2)
        return ok(v);
    if (!v.block_hosting)
        return v.block_hosting === null
            ? err(409, "volume_not_ready", `volume ${v.name} is stopped`)
            : err(404, "not_block_hosting", `volume ${v.name} hosts no block devices`, 2);

    if (s[2] === "blocks") {
        if (c.name === "errors")
            return err(503, "daemon_unavailable", "gluster-blockd does not answer: Connection failed");
        if (s.length === 3) {
            const detail = query.detail !== undefined && query.detail !== "0" && query.detail !== "false";
            return ok({ volume: v.name, blocks: c.blocks.map(b => detail ? blockJson(c, b) : { name: b.name }) });
        }
        const b = c.blocks.find(x => x.name === s[3]);
        return b ? ok(blockJson(c, b)) : err(404, "block_not_found", `block ${vol}/${s[3]} does not exist`, 2);
    }
    if (s[2] === "hosts") {
        if (c.name === "errors")
            return err(504, "daemon_timeout", "gluster-blockd did not answer within 120 seconds");
        if (s.length === 3) {
            const hosts = c.hosts.map(h => hostJson(c, h, false));
            const healthy = hosts.every(h => !h.problems.length) && c.blocks.every(b => !b.failed.length);
            return ok({ volume: v.name, healthy, hosts });
        }
        const h = hostOf(s[3]);
        if (!h)
            return err(404, "host_not_found", `host ${s[3]} exports no block devices of volume ${v.name}`, 2);
        if (s.length === 5 && s[4] === "metrics")
            return ok(hostMetricsJson(c, h));
        if (s.length === 4)
            return ok(hostJson(c, h, true));
        return err(404, "not_found", "no such resource");
    }
    if (s[2] === "operations") {
        if (s.length === 3)
            return ok({ volume: v.name, busy: Boolean(c.ops.current), current: c.ops.current, last: c.ops.last });
        const op = [c.ops.current, c.ops.last].find(o => o && o.id === s[3]);
        return op ? ok({ ...op, volume: v.name, result: null })
            : err(404, "operation_not_found", `operation ${s[3]} is not known on volume ${v.name}`, 2);
    }
    return err(404, "not_found", "no such resource");
}

const NAME_RE = /^[A-Za-z0-9_-]{1,254}$/;
const CREATE_FIELDS = ["name", "size_bytes", "hosts", "ha", "auth", "prealloc", "zerofill", "ring_buffer_mb",
                       "block_size", "io_timeout_sec", "storage", "confirm"];

function badFields(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
        return "the body must be a JSON object";
    const unknown = Object.keys(body).filter(k => !allowed.includes(k));
    return unknown.length ? `unknown field ${unknown[0]}` : null;
}

/* the first host of @hosts that does not answer */
function deadHost(c, hosts) {
    return hosts.find(h => c.hosts.find(x => x.host === h)?.daemon === "unreachable");
}

function accepted(changes, c, o) {
    o.id = `00000000-0000-4000-8000-${String(changes.next++).padStart(12, "0")}`;
    o.started = c.now;
    changes.ops.push(o);
    return { status: 202, body: { id: o.id, volume: "vmstore", operation: o.operation, block: o.block ?? null,
                                  state: "running", error: null, result: null } };
}

/* PATCH prio_path: at once, 200 with the block */
function prioPath(c, changes, v, b, body, busy) {
    const to = body.prio_path;
    if (typeof to !== "string" || !b.hosts.includes(to))
        return err(400, "invalid_request", `${to} is not a host of block ${v.name}/${b.name}`);
    const h = c.hosts.find(x => x.host === to);
    if (h.maintenance !== "active")
        return err(409, "refused", `host ${to} is in maintenance (${h.maintenance.toUpperCase()})`, 16);
    if (h.daemon === "unreachable")
        return err(502, "host_unreachable", `host ${to} does not answer: No route to host`, 113);
    const dead = deadHost(c, b.hosts);
    if (dead && !body.force) {
        return err(502, "host_unreachable", `host ${dead} does not answer: No route to host; ` +
                   "force skips it, reload the block there once it is back", 113);
    }
    if (busy())
        return busy();
    if (b.prio !== to) {
        changes.ops.push({ operation: "prio-path", block: b.name, host: to, started: c.now, duration: 0 });
        b.prio = to;
    }
    return ok(blockJson(c, b));
}

const REBALANCE_FIELDS = ["dry_run"];

function rebalance(c, changes, v, body, busy) {
    const bad = body === null ? null : badFields(body, REBALANCE_FIELDS);
    if (bad)
        return err(400, "invalid_request", bad);
    if (body?.dry_run !== undefined && typeof body.dry_run !== "boolean")
        return err(400, "invalid_request", "dry_run: true or false");
    const plan = rebalancePlan(c);
    if (body?.dry_run)
        return ok({ volume: v.name, dry_run: true, ...plan });
    if (busy())
        return busy();
    if (!plan.moves.length)
        return ok({ volume: v.name, dry_run: false, ...plan });
    return accepted(changes, c, {
        operation: "rebalance", moves: plan.moves, duration: 3 + plan.moves.length,
        phase: "moving prio paths", step: "moving prio paths", total: plan.moves.length,
    });
}

const MAINT_FIELDS = ["action", "force", "rebalance", "confirm"];

function maintenance(c, changes, addr, body, busy) {
    const bad = badFields(body, MAINT_FIELDS);
    if (bad)
        return err(400, "invalid_request", bad);
    if (body.action !== "start" && body.action !== "stop")
        return err(400, "invalid_request", "action: start or stop");
    if (body.action === "start" && body.rebalance !== undefined)
        return err(400, "invalid_request", "rebalance is for stop");
    for (const k of ["force", "rebalance", "confirm"]) {
        if (body[k] !== undefined && typeof body[k] !== "boolean")
            return err(400, "invalid_request", `${k}: true or false`);
    }
    const h = c.hosts.find(x => x.host === addr);
    if (!h)
        return err(404, "host_not_found", `host ${addr} exports no block devices of volume vmstore`, 2);
    const down = h.daemon === "unreachable";

    if (body.action === "stop") {
        if (h.maintenance === "active")
            return err(409, "refused", `host ${addr} is not in maintenance`, 16);
        if (down)
            return err(502, "host_unreachable", `host ${addr} does not answer (No route to host)`, 113);
        if (h.tcmu !== "running" && !body.force)
            return err(409, "refused", `tcmu-runner is ${h.tcmu} on host ${addr}; start it or use 'force'`, 16);
        if (busy())
            return busy();
        return accepted(changes, c, {
            operation: "maintenance-stop", host: addr, rebalance: Boolean(body.rebalance), duration: 6,
            phase: "enabling TPGs", step: "enabling TPGs", total: c.blocks.filter(b => b.hosts.includes(addr)).length,
        });
    }

    if (h.maintenance === "maintenance")
        return err(409, "refused", `host ${addr} is in maintenance already`, 16);
    const mine = c.blocks.filter(b => b.hosts.includes(addr));
    const nopath = mine.filter(b => !b.hosts.some(x => x !== addr && eligible(c, x))).map(b => b.name);
    if (!body.force) {
        if (nopath.length) {
            return err(409, "refused", `blocks would lose their last working path: ${nopath.join(" ")}; ` +
                       "use 'force' to take the host out anyway", 16);
        }
        if (down) {
            return err(502, "host_unreachable", `host ${addr} does not answer (No route to host), its TPGs can not ` +
                       "be disabled; use 'force' to mark it in maintenance anyway", 113);
        }
    } else if (!body.confirm) {
        const busyLuns = down ? [] : mine.filter(b => b.prio === addr && b.initiators.length);
        let warn = `WARNING: 'force' takes ${addr} out of service for volume vmstore without waiting for the ` +
            "initiators to stop their I/O on it:\n";
        if (down)
            warn += "  - the host does not answer (No route to host), its TPGs stay as they are\n";
        if (nopath.length)
            warn += `  - these blocks lose their last working path, their initiators get I/O errors: ${nopath.join(" ")}\n`;
        if (busyLuns.length) {
            warn += "  - LUNs with I/O right now, it fails over to the other paths (or errors if there are none):\n";
            for (const b of busyLuns)
                warn += `      ${b.name}: ${b.initiators.join(" ")}\n`;
        }
        return err(409, "confirm_required", warn);
    }
    if (busy())
        return busy();
    /* its prio paths go to the other host of each block with the fewest */
    const count = {};
    for (const x of c.hosts)
        count[x.host] = c.blocks.filter(b => b.prio === x.host).length;
    const moves = [];
    for (const b of mine.filter(x => x.prio === addr)) {
        const cands = b.hosts.filter(x => x !== addr && eligible(c, x));
        if (!cands.length)
            continue;
        const to = cands.reduce((a, x) => (count[x] < count[a] ? x : a));
        moves.push({ name: b.name, from: addr, to });
        count[to]++;
    }
    return accepted(changes, c, {
        operation: "maintenance-start", host: addr, moves, duration: body.force ? 4 : 12,
        phase: body.force ? "disabling TPGs" : "waiting for idle I/O", step: "waiting for idle I/O",
        total: mine.length,
    });
}

/*
 * The answer of the mock to POST/PATCH/DELETE of blocks in cluster @c (with
 * @changes laid over it); a change the mock accepts goes into @changes.
 */
export function write(c, changes, method, segs, query = {}, body = null) {
    const s = segs.slice(2);
    const route = s[2] === "blocks" && s.length <= 4 ? "blocks"
        : s[2] === "rebalance" && s.length === 3 ? "rebalance"
            : s[2] === "hosts" && s.length === 5 && s[4] === "maintenance" ? "maintenance" : null;
    if (segs[0] !== "api" || segs[1] !== "v1" || s[0] !== "volumes" || !route)
        return err(405, "method_not_allowed", `the mock does not change ${segs.join("/")}`);
    /* the errors of the volume, as for reading */
    const pre = answer(c, ["api", "v1", "volumes", s[1], "blocks"]);
    if (pre.status !== 200)
        return pre;
    const v = c.volumes.find(x => x.name === s[1]);
    if (v.name !== "vmstore")
        return err(405, "method_not_allowed", "the mock changes only vmstore");
    const busy = () => c.ops.current &&
        err(423, "volume_busy", `Volume ${v.name} is busy: ${c.ops.current.operation} of block ` +
            `${c.ops.current.block} is in progress on ${c.ops.current.node} (${c.ops.current.phase}).`);

    if (route === "rebalance")
        return method === "POST" ? rebalance(c, changes, v, body, busy) : err(405, "method_not_allowed", "POST only");
    if (route === "maintenance")
        return method === "POST" ? maintenance(c, changes, s[3], body, busy) : err(405, "method_not_allowed", "POST only");

    if (s.length === 3 && method === "POST") {
        const bad = badFields(body, CREATE_FIELDS);
        if (bad)
            return err(400, "invalid_request", bad);
        if (!NAME_RE.test(body.name || ""))
            return err(400, "invalid_request", "name: letters, digits, _ and -, at most 254");
        if (!Number.isInteger(body.size_bytes) || body.size_bytes < 1)
            return err(400, "invalid_request", "size_bytes: a positive integer");
        if (!Array.isArray(body.hosts) || !body.hosts.length || body.hosts.some(h => typeof h !== "string"))
            return err(400, "invalid_request", "hosts: a list of IP addresses");
        if (body.ha !== undefined && body.ha !== body.hosts.length)
            return err(400, "invalid_request", "ha must be the number of hosts");
        const unknown = body.hosts.find(h => !c.hosts.some(x => x.host === h));
        if (unknown)
            return err(400, "invalid_request", `host ${unknown} runs no gluster-blockd of this cluster`);
        const old = c.blocks.find(b => b.name === body.name);
        if (old) {
            return old.size === body.size_bytes && old.hosts.join() === body.hosts.join()
                ? ok(blockJson(c, old))
                : err(409, "already_exists", `block ${v.name}/${body.name} already exists`, 17);
        }
        const thin = body.prealloc === "no";
        if (thin && v.type === "disperse" && !body.confirm) {
            return err(409, "confirm_required",
                       `WARNING: volume ${v.name} is a dispersed (erasure coded) volume.\n` +
                       "A thin provisioned block file ('prealloc no') allocates space on the fly on such a " +
                       "volume, which can race with concurrent writes and UNMAP/WRITE SAME from the initiator " +
                       "and lead to I/O errors or inconsistent data.\nUse 'prealloc full' for blocks on dispersed volumes.");
        }
        const dead = deadHost(c, body.hosts);
        if (dead)
            return err(502, "host_unreachable", `host ${dead} does not answer: No route to host`, 113);
        if (!thin && body.size_bytes > v.free_bytes)
            return err(507, "no_space", `volume ${v.name} has ${v.free_bytes} bytes free`, 28);
        if (busy())
            return busy();
        const gbid = `0c0ffee0-${String(changes.next).padStart(4, "0")}-4000-a000-${body.name.length.toString(16).padStart(12, "0")}`;
        return accepted(changes, c, {
            operation: "create", block: body.name, gbid, size_bytes: body.size_bytes,
            duration: DURATION[thin ? "create-thin" : "create"],
            phase: thin ? "configuring hosts" : "allocating storage",
            step: thin ? "configuring hosts" : "allocating space",
            total: thin ? body.hosts.length : body.size_bytes, bytes: !thin,
            spec: { name: body.name, gbid, size: body.size_bytes, hosts: body.hosts, prio: body.hosts[0],
                    auth: Boolean(body.auth), prealloc: thin ? "no" : "full", failed: [], initiators: [] },
        });
    }
    if (s.length !== 4 || !["PATCH", "DELETE"].includes(method))
        return err(405, "method_not_allowed", `${method} is not allowed here`);

    const b = c.blocks.find(x => x.name === s[3]);
    if (method === "DELETE") {
        if (body)
            return err(400, "invalid_request", "delete takes no body: unlink_storage and force are query arguments");
        if (!b)
            return { status: 204, body: null };
        const force = query.force === "1" || query.force === "true";
        const dead = deadHost(c, b.hosts);
        if (dead && !force)
            return err(502, "host_unreachable", `host ${dead} does not answer: No route to host; force deletes anyway`, 113);
        if (busy())
            return busy();
        return accepted(changes, c, {
            operation: "delete", block: b.name, gbid: b.gbid, size_bytes: b.size, duration: DURATION.delete,
            phase: "deleting on hosts", step: "deleting on hosts", total: b.hosts.length,
        });
    }

    const bad = badFields(body, ["size_bytes", "force", "auth", "prio_path"]);
    if (bad)
        return err(400, "invalid_request", bad);
    if (!b)
        return err(404, "block_not_found", `block ${v.name}/${s[3]} does not exist`, 2);
    const asked = ["size_bytes", "auth", "prio_path"].filter(k => body[k] !== undefined);
    if (asked.length !== 1)
        return err(400, "invalid_request", "exactly one of size_bytes, auth, prio_path");
    if (body.prio_path !== undefined)
        return prioPath(c, changes, v, b, body, busy);
    if (body.auth !== undefined)
        return err(405, "method_not_allowed", "the mock does not change auth");
    if (!Number.isInteger(body.size_bytes) || body.size_bytes < 1)
        return err(400, "invalid_request", "size_bytes: a positive integer");
    if (body.size_bytes < b.size && !body.force) {
        return err(409, "force_required", `block ${v.name}/${b.name} has ${b.size} bytes, shrinking it to ` +
                   `${body.size_bytes} loses the data at its end: send "force": true`);
    }
    const dead = deadHost(c, b.hosts);
    if (dead)
        return err(502, "host_unreachable", `host ${dead} does not answer: No route to host`, 113);
    if (busy())
        return busy();
    return accepted(changes, c, {
        operation: "modify-size", block: b.name, gbid: b.gbid, size_bytes: body.size_bytes,
        duration: DURATION["modify-size"], phase: "resizing on hosts", step: "resizing on hosts",
        total: b.hosts.length,
    });
}

/* the paths the contract test asks in every scenario */
export function samplePaths(c) {
    const b = c.blocks[0].name;
    const paths = ["/api/v1", "/healthz", "/api/v1/version", "/api/v1/version?volume=vmstore",
                   "/api/v1/version?volume=nosuch", "/api/v1/volumes", "/api/v1/volumes/vmstore",
                   "/api/v1/volumes/nosuch", "/api/v1/volumes/ec-archive/blocks", "/api/v1/volumes/logs/blocks",
                   "/api/v1/volumes/vmstore/blocks", "/api/v1/volumes/vmstore/blocks?detail=1",
                   `/api/v1/volumes/vmstore/blocks/${b}`, "/api/v1/volumes/vmstore/blocks/nosuch",
                   "/api/v1/volumes/vmstore/hosts", "/api/v1/volumes/vmstore/hosts/10.0.0.99",
                   "/api/v1/volumes/vmstore/operations", "/api/v1/volumes/vmstore/operations/" + c.ops.last.id];
    for (const h of c.hosts) {
        paths.push(`/api/v1/volumes/vmstore/hosts/${h.host}`);
        paths.push(`/api/v1/volumes/vmstore/hosts/${h.host}/metrics`);
    }
    if (c.ops.current)
        paths.push(`/api/v1/volumes/vmstore/operations/${c.ops.current.id}`);
    return paths;
}

export function parse(url) {
    const u = new URL(url, "http://localhost");
    return { segs: u.pathname.split("/").filter(Boolean), query: Object.fromEntries(u.searchParams) };
}
