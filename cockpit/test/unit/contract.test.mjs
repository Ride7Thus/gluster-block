// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// The mock apid answers what the contract says, in every scenario: the UI
// reviewed against the mock is the UI that works against gluster-block-apid.

import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENARIOS, answer, cluster, newChanges, parse, samplePaths, write } from "../mock-apid/scenarios.mjs";
import { schemaOf, validate } from "./openapi.mjs";

for (const name of Object.keys(SCENARIOS).filter(s => s !== "apid-down")) {
    test(`mock answers follow the contract: ${name}`, () => {
        const c = cluster(name);
        for (const url of samplePaths(c)) {
            const { segs, query } = parse(url);
            const a = answer(c, segs, query);
            const schema = schemaOf(segs, a.status);
            const errors = validate(a.body, schema);
            assert.equal(errors, null, `${name} ${url} (${a.status}, ${schema}): ${errors}`);
            if (schema === "BlockList" && query.detail) {
                for (const b of a.body.blocks)
                    assert.equal(validate(b, "Block"), null, `${name} ${url}: block ${b.name}`);
            }
        }
    });
}

test("scenarios have what their names say", () => {
    assert.equal(cluster("big").blocks.length, 500);
    assert.equal(cluster("big").hosts.length, 8);
    const wide = cluster("wide");
    assert.equal(wide.hosts.length, 5);
    assert.ok(wide.blocks.some(b => b.hosts.length === 5), "a block on more than 3 hosts");
    const wh = answer(wide, parse(`/api/v1/volumes/vmstore/hosts/${wide.hosts[0].host}`).segs).body;
    assert.ok(wh.block_states.some(b => b.sessions.length > 1), "a path with several initiators");
    const down = answer(cluster("host-down"), parse("/api/v1/volumes/vmstore/hosts").segs);
    assert.ok(down.body.hosts.some(h => h.daemon === "unreachable"));
    assert.equal(down.body.healthy, false);
    const mixed = answer(cluster("mixed-versions"), ...Object.values(parse("/api/v1/version?volume=vmstore")));
    assert.ok(!mixed.body.features.includes("host_maintenance"), "old host narrows the features");
    const maint = answer(cluster("maintenance"), parse("/api/v1/volumes/vmstore/operations").segs);
    assert.equal(maint.body.current.operation, "maintenance-start");
    const mh = answer(cluster("maintenance"), parse("/api/v1/volumes/vmstore/hosts").segs).body.hosts;
    const inMaint = mh.find(h => h.maintenance === "maintenance");
    assert.ok(inMaint && mh.some(h => h.maintenance === "entering"), "both states shown");
    assert.equal(inMaint.tpg_enabled, 0, "TPGs disabled in maintenance");
    assert.equal(inMaint.prio_paths, 0, "no prio path on a host in maintenance");
    const c = cluster("maintenance");
    const away = c.hosts.filter(h => h.maintenance !== "active").map(h => h.host);
    assert.ok(c.blocks.every(b => !away.includes(b.prio) || b.hosts.every(h => away.includes(h))),
              "blocks keep their prio paths off hosts in or entering maintenance when they can");
    assert.equal(answer(cluster("errors"), parse("/api/v1/volumes/vmstore/blocks").segs).status, 503);
});

/* the schema of the answer of a change */
function changeSchema(status) {
    return status >= 400 ? "Error" : status === 202 ? "OperationAccepted" : status === 200 ? "Block" : null;
}

for (const name of Object.keys(SCENARIOS).filter(s => s !== "apid-down")) {
    test(`changes of the mock follow the contract: ${name}`, () => {
        const changes = newChanges();
        const t0 = 2000000;
        /* long after the operations of the scenario itself */
        const at = t => cluster(name, t0 + t, t0 - 600, changes);
        const send = (t, method, url, body) => {
            const { segs, query } = parse(url);
            const a = write(at(t), changes, method, segs, query, body);
            const schema = changeSchema(a.status);
            if (schema)
                assert.equal(validate(a.body, schema), null, `${name} ${method} ${url} (${a.status})`);
            else
                assert.equal(a.body, null);
            return a;
        };
        const c = at(0);
        const hosts = c.hosts.filter(h => h.daemon === "up").slice(0, 2).map(h => h.host);
        const blocks = "/api/v1/volumes/vmstore/blocks";

        assert.equal(send(0, "POST", blocks, { name: "bad name", size_bytes: 1, hosts }).status,
                     name === "errors" ? 503 : 400);
        assert.equal(send(0, "POST", blocks, { name: "x", size_bytes: 1, hosts, oops: 1 }).status,
                     name === "errors" ? 503 : 400);
        assert.equal(send(0, "DELETE", `${blocks}/nosuch`).status, name === "errors" ? 503 : 204);
        if (name === "errors")
            return;
        if (c.ops.current) {
            /* the scenario runs an operation of its own all the time */
            assert.equal(send(0, "POST", blocks, { name: "new", size_bytes: 1 << 30, hosts }).body.error.code,
                         "volume_busy");
            return;
        }

        const thin = send(0, "POST", blocks, { name: "new-thin", size_bytes: 1 << 30, hosts, prealloc: "no" });
        if (name === "wide") {
            assert.equal(thin.body.error.code, "confirm_required", "thin on a dispersed volume");
            const go = send(0, "POST", blocks, { name: "new-thin", size_bytes: 1 << 30, hosts, prealloc: "no",
                                                 confirm: true });
            assert.equal(go.status, 202);
        } else {
            assert.equal(thin.status, 202);
        }
        /* one long operation at a time */
        assert.equal(send(1, "POST", blocks, { name: "other", size_bytes: 1 << 30, hosts }).status, 423);
        const running = answer(at(1), parse(`/api/v1/volumes/vmstore/blocks/new-thin`).segs).body;
        assert.equal(running.create_state, "in_progress");
        const op = changes.ops[0];
        const detail = answer(at(1), parse(`/api/v1/volumes/vmstore/operations/${op.id}`).segs);
        assert.equal(validate(detail.body, "OperationDetail"), null);
        assert.equal(detail.body.state, "running");

        /* done: the block is there, the same create answers it */
        assert.equal(answer(at(60), parse(`/api/v1/volumes/vmstore/blocks/new-thin`).segs).body.create_state, "done");
        const again = send(60, "POST", blocks, { name: "new-thin", size_bytes: 1 << 30, hosts, prealloc: "no",
                                                  confirm: true });
        assert.equal(again.status, 200);
        const GIB2 = 2 * 1024 ** 3;     /* 2 << 30 is a negative int32 */
        assert.equal(send(60, "POST", blocks, { name: "new-thin", size_bytes: GIB2, hosts }).status, 409);

        assert.equal(send(60, "PATCH", `${blocks}/new-thin`, { size_bytes: 1 << 20 }).body.error.code, "force_required");
        assert.equal(send(60, "PATCH", `${blocks}/new-thin`, { size_bytes: GIB2 }).status, 202);
        assert.equal(answer(at(120), parse(`${blocks}/new-thin`).segs).body.size_bytes, GIB2);

        assert.equal(send(120, "DELETE", `${blocks}/new-thin?unlink_storage=1`).status, 202);
        assert.equal(answer(at(200), parse(`${blocks}/new-thin`).segs).status, 404);
        const ops = answer(at(200), parse("/api/v1/volumes/vmstore/operations").segs).body;
        assert.equal(validate(ops, "OperationList"), null);
        assert.equal(ops.last.operation, "delete");
        assert.equal(ops.last.state, "succeeded");

        if (name === "host-down") {
            const dead = c.hosts.find(h => h.daemon === "unreachable").host;
            const b = c.blocks.find(x => x.hosts.includes(dead)).name;
            assert.equal(send(200, "DELETE", `${blocks}/${b}`).body.error.code, "host_unreachable");
            assert.equal(send(200, "DELETE", `${blocks}/${b}?force=1`).status, 202);
        }
    });
}

test("a create in progress advances with time", () => {
    const now = 1000000;
    const early = cluster("healthy", now, now - 5).ops.current;
    const later = cluster("healthy", now, now - 50).ops.current;
    assert.ok(later.step.percent > early.step.percent);
    assert.equal(cluster("healthy", now, now - 120).ops.current, null);
});
