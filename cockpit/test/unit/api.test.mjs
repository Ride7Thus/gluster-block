// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// The client of the API and the helpers: errors of the bridge and of the
// API, compatibility, features, formats. With GB_FIXTURES (the fixtures that
// tests/functional/ records from the real gluster-block-apid) also on those.

import "./cockpit-stub.mjs";

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { ApiError, api, isOperation, request, setHttp, toApiError } from "../../src/api.js";
import { apiCompatible, formatBytes, formatDuration, hasFeature } from "../../src/util.js";
import { validate } from "./openapi.mjs";

test("errors of the API become ApiError with code and errno", () => {
    const body = JSON.stringify({ error: { code: "volume_busy", message: "busy", errno: 16 } });
    const e = toApiError({ status: 423, reason: "Locked", message: body });
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 423);
    assert.equal(e.code, "volume_busy");
    assert.equal(e.errno, 16);
});

test("problems of the bridge become codes the UI explains", () => {
    assert.equal(toApiError({ problem: "not-found", message: "x" }).code, "apid_unavailable");
    assert.equal(toApiError({ problem: "access-denied" }).code, "access_denied");
    assert.equal(toApiError({ message: "connect(): No such file or directory" }).code, "apid_unavailable");
    assert.equal(toApiError({ status: 502, reason: "Bad Gateway", message: "<html>" }).code, "http_error");
});

test("request: paths, query, bodies, 204", async () => {
    const seen = [];
    setHttp({
        request(o) {
            seen.push(o);
            return Promise.resolve(o.path.endsWith("/gone") ? "" : '{"ok":true}');
        },
    });
    assert.deepEqual(await api.blocks("vol-1", true), { ok: true });
    assert.equal(seen[0].path, "/api/v1/volumes/vol-1/blocks");
    assert.deepEqual(seen[0].params, { detail: "1" });
    assert.equal(seen[0].body, "");
    assert.equal(await request("DELETE", "/gone"), null);
    await request("POST", "/x", { a: 1 });
    assert.equal(seen[2].body, '{"a":1}');
    assert.equal(seen[2].headers["Content-Type"], "application/json");

    setHttp({ request: () => Promise.reject({ status: 404, message: '{"error":{"code":"block_not_found","message":"no"}}' }) });
    await assert.rejects(api.block("v", "b"), e => e.code === "block_not_found" && e.status === 404);
    setHttp({ request: () => Promise.resolve("not json") });
    await assert.rejects(api.volumes(), e => e.code === "bad_answer");
});

test("changes: methods, bodies, query of delete, operation or block", async () => {
    const seen = [];
    setHttp({ request(o) { seen.push(o); return Promise.resolve('{"id":"1","state":"running","volume":"v"}') } });
    const op = await api.createBlock("v", { name: "b", size_bytes: 1, hosts: ["10.0.0.1"] });
    assert.ok(isOperation(op));
    assert.equal(seen[0].method, "POST");
    assert.equal(seen[0].path, "/api/v1/volumes/v/blocks");
    await api.changeBlock("v", "b", { size_bytes: 2, force: true });
    assert.equal(seen[1].method, "PATCH");
    assert.deepEqual(JSON.parse(seen[1].body), { size_bytes: 2, force: true });
    await api.deleteBlock("v", "b");
    assert.deepEqual(seen[2].params, { unlink_storage: "1" });
    assert.equal(seen[2].body, "");
    await api.deleteBlock("v", "b", { unlinkStorage: false, force: true });
    assert.deepEqual(seen[3].params, { unlink_storage: "0", force: "1" });
    assert.ok(!isOperation({ name: "b", iqn: "iqn.x", state: "running" }), "a block is no operation");
    assert.ok(!isOperation(null));
});

test("compatibility and features", () => {
    assert.ok(apiCompatible({ api_version: "1.1" }));
    assert.ok(apiCompatible({ api_version: "1.7" }));
    assert.ok(!apiCompatible({ api_version: "2.0" }));
    assert.ok(!apiCompatible(null));
    assert.ok(hasFeature({ features: ["prio_path"] }, "prio_path"));
    assert.ok(!hasFeature({ features: [] }, "prio_path"));
    assert.ok(!hasFeature(undefined, "prio_path"));
});

test("formats", () => {
    assert.equal(formatBytes(16 * 1024 * 1024), "16 MiB");
    assert.equal(formatBytes(1536 * 1024 * 1024), "1.5 GiB");
    assert.equal(formatBytes(1023), "1023 B");
    assert.equal(formatBytes(null), "—");
    assert.equal(formatDuration(42), "42 s");
    assert.equal(formatDuration(3700), "1 h 1 min");
});

const FIXTURES = process.env.GB_FIXTURES;

test("fixtures of the real gluster-block-apid", { skip: !FIXTURES && "GB_FIXTURES not set" }, () => {
    const read = n => JSON.parse(fs.readFileSync(path.join(FIXTURES, n + ".json"), "utf8"));
    const version = read("version-volume");
    assert.ok(apiCompatible(version), "the plugin speaks the API of this apid");
    assert.equal(validate(version, "Version"), null);
    for (const f of ["volumes", "blocks-detail", "hosts", "host", "operations"]) {
        if (fs.existsSync(path.join(FIXTURES, f + ".json")))
            assert.ok(read(f), f);
    }
    for (const f of fs.readdirSync(FIXTURES).filter(f => f.startsWith("error-"))) {
        const doc = JSON.parse(fs.readFileSync(path.join(FIXTURES, f), "utf8"));
        const e = toApiError({ status: 400, message: JSON.stringify(doc) });
        assert.equal(e.code, doc.error.code, f);
    }
    const blocks = read("blocks-detail");
    for (const b of blocks.blocks)
        assert.notEqual(formatBytes(b.size_bytes), "—", b.name);
});
