// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// The mock apid answers what the contract says, in every scenario: the UI
// reviewed against the mock is the UI that works against gluster-block-apid.

import assert from "node:assert/strict";
import { test } from "node:test";

import { SCENARIOS, answer, cluster, parse, samplePaths } from "../mock-apid/scenarios.mjs";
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

test("a create in progress advances with time", () => {
    const now = 1000000;
    const early = cluster("healthy", now, now - 5).ops.current;
    const later = cluster("healthy", now, now - 50).ops.current;
    assert.ok(later.step.percent > early.step.percent);
    assert.equal(cluster("healthy", now, now - 120).ops.current, null);
});
