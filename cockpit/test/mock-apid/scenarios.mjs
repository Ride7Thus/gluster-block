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
              "create_load_balance", "modify_prio", "host_maintenance"];
const OLD_CAPS = CAPS.filter(c => !["modify_prio", "host_maintenance"].includes(c));
const FEATURES = {
    volumes: [], block_create: ["create"], block_delete: ["delete"], async_delete: ["delete"],
    block_resize: ["modify_size"], block_auth: ["create_auth", "modify_auth"],
    prio_path: ["modify_prio"], rebalance: ["modify_prio"],
    host_maintenance: ["host_maintenance", "modify_prio"],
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

/* the cluster of a scenario: hosts, volumes, blocks, operations */
export function cluster(name, now = Math.floor(Date.now() / 1000), started = now - 20) {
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
    if (name === "maintenance") {
        ops.current = {
            id: "0b1c2d3e-4f50-4617-a829-3a4b5c6d7e8f", volume: "vmstore", operation: "maintenance-start", block: "",
            gbid: "", node: hosts[0].host, state: "running", phase: "waiting for idle I/O",
            size_bytes: null, allocated: null, step: null,
            started_at: now - 35, updated_at: now, finished_at: null, error: null,
        };
    }
    ops.last = {
        id: "9a8b7c6d-5e4f-4321-8fed-cba987654321", volume: "vmstore", operation: "modify-size", block: blocks[0].name,
        gbid: blocks[0].gbid, node: hosts[0].host, state: "succeeded", phase: "done",
        size_bytes: blocks[0].size, allocated: null, step: null,
        started_at: now - 3600, updated_at: now - 3590, finished_at: now - 3590, error: null,
    };

    /* preallocated blocks take their whole size; "big" fills the volume up */
    const used = blocks.reduce((n, b) => n + (b.prealloc === "full" ? b.size : Math.floor(b.size / 10)), 0);
    const vmSize = name === "big" ? Math.ceil(used / 0.9 / (1024 * GIB)) * 1024 * GIB : 4 * 1024 * GIB;
    const volumes = [
        { name: "vmstore", type: "replicate", status: "started", brick_count: "1 x 3 = 3",
          bricks: hosts.slice(0, 3).map(h => ({ host: h.host, path: "/bricks/vmstore", arbiter: false })),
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

    return { name, hosts, blocks, ops, volumes, now, started };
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
        prealloc: b.prealloc, create_state: "done",
        auth: { enabled: b.auth, username: b.auth ? b.gbid : null },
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
    const index = { api_version: "1.1", apid_version: VERSION };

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
        return h ? ok(hostJson(c, h, true))
            : err(404, "host_not_found", `host ${s[3]} exports no block devices of volume ${v.name}`, 2);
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
    for (const h of c.hosts)
        paths.push(`/api/v1/volumes/vmstore/hosts/${h.host}`);
    if (c.ops.current)
        paths.push(`/api/v1/volumes/vmstore/operations/${c.ops.current.id}`);
    return paths;
}

export function parse(url) {
    const u = new URL(url, "http://localhost");
    return { segs: u.pathname.split("/").filter(Boolean), query: Object.fromEntries(u.searchParams) };
}
