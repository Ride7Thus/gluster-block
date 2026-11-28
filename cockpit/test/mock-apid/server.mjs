#!/usr/bin/env node
//
// Copyright (c) 2026 gluster-block contributors
// This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
//
// Mock of gluster-block-apid with the scenarios of scenarios.mjs.
//
//   server.mjs --dev [--port 8080]   level 1: the plugin from dist/ without Cockpit,
//                                    the shim of cockpit.js, the API, on http://localhost:8080
//   server.mjs --unix <socket>       level 2: the API on a unix socket, for cockpit-ws
//
// Scenario: header X-GB-Scenario (the dev shim sends it), else GB_SCENARIO, else healthy.
// Creates, resizes and deletes of the plugin run as operations and stay
// until the server stops, per scenario and session (header X-GB-Session,
// ?session= of the dev page); GET /mock/reset forgets them.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SCENARIOS, answer, cluster, newChanges, parse, write } from "./scenarios.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOP = path.join(HERE, "..", "..");
const DIST = path.join(TOP, process.env.DIST || "dist");
const SHIM = path.join(TOP, "test", "devel", "cockpit-shim.js");

const argv = process.argv.slice(2);
const opt = name => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
};
const dev = argv.includes("--dev");
const port = Number(opt("--port") || 8080);
const unixPath = opt("--unix");
const started = Math.floor(Date.now() / 1000);

const TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".json": "application/json",
                ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml", ".png": "image/png",
                ".map": "application/json", ".txt": "text/plain" };

function send(res, status, body, type = "application/json") {
    const data = body === null ? "" : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(status === 204 ? undefined : data);
}

function serveFile(res, file) {
    fs.readFile(file, (e, data) => {
        if (e)
            return send(res, 404, "not found", "text/plain");
        send(res, 200, data, TYPES[path.extname(file)] || "application/octet-stream");
    });
}

function cookie(req, name) {
    const m = (req.headers.cookie || "").match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return m ? decodeURIComponent(m[1]) : undefined;
}

async function api(req, res, url) {
    const scenario = req.headers["x-gb-scenario"] || process.env.GB_SCENARIO || "healthy";
    if (!SCENARIOS[scenario])
        return send(res, 400, { error: { code: "invalid_request", message: `no scenario ${scenario}` } });
    if (scenario === "apid-down") {
        /* what the bridge reports when nothing listens on the socket */
        res.writeHead(502, { "X-GB-Problem": "not-found" });
        return res.end("");
    }
    if (scenario === "slow")
        await new Promise(r => setTimeout(r, 2000 + Math.random() * 3000));
    const key = `${scenario}/${req.headers["x-gb-session"] || ""}`;
    const changes = CHANGES[key] = CHANGES[key] || newChanges();
    const c = cluster(scenario, Math.floor(Date.now() / 1000), started, changes);
    const { segs, query } = parse(url);
    if (req.method === "GET" || req.method === "HEAD") {
        const a = answer(c, segs, query);
        return send(res, a.status, a.body);
    }
    const text = await readBody(req);
    let body = null;
    if (text) {
        try {
            body = JSON.parse(text);
        } catch {
            return send(res, 400, { error: { code: "invalid_request", message: "the body is no JSON" } });
        }
    }
    const a = write(c, changes, req.method, segs, query, body);
    send(res, a.status, a.body);
}

/* what the plugin changed, per scenario/session, until the server stops or /mock/reset */
const CHANGES = {};

function readBody(req) {
    return new Promise((resolve, reject) => {
        let data = "";
        req.setEncoding("utf8");
        req.on("data", d => { data += d });
        req.on("end", () => resolve(data));
        req.on("error", reject);
    });
}

const server = http.createServer((req, res) => {
    const url = req.url;
    console.log(`${new Date().toISOString()} ${req.method} ${url}`);
    if (url.startsWith("/api/") || url === "/healthz")
        return api(req, res, url).catch(e => send(res, 500, String(e), "text/plain"));
    if (url === "/mock/reset") {
        for (const k of Object.keys(CHANGES))
            delete CHANGES[k];
        return send(res, 204, null);
    }
    if (!dev)
        return send(res, 404, { error: { code: "not_found", message: "no such resource" } });

    /* level 1: the page of Cockpit without Cockpit */
    const p = new URL(url, "http://localhost").pathname;
    if (p === "/" || p === "/gluster-block" || p === "/gluster-block/")
        return res.writeHead(302, { Location: "/gluster-block/index.html" }).end();
    if (p === "/base1/cockpit.js")
        return serveFile(res, SHIM);
    if (p === "/gluster-block/po.js") {
        const lang = cookie(req, "CockpitLang") || "en";
        const file = path.join(DIST, `po.${lang.replace(/[^a-zA-Z_]/g, "")}.js`);
        return fs.existsSync(file) ? serveFile(res, file) : send(res, 200, "", "text/javascript");
    }
    if (p.startsWith("/gluster-block/")) {
        const file = path.normalize(path.join(DIST, p.slice("/gluster-block/".length)));
        if (!file.startsWith(DIST))
            return send(res, 403, "no", "text/plain");
        return serveFile(res, file);
    }
    send(res, 404, "not found", "text/plain");
});

if (unixPath) {
    fs.mkdirSync(path.dirname(unixPath), { recursive: true });
    fs.rmSync(unixPath, { force: true });
    server.listen(unixPath, () => {
        fs.chmodSync(unixPath, 0o600);
        console.log(`mock gluster-block-apid on ${unixPath}, scenario ${process.env.GB_SCENARIO || "healthy"}`);
    });
} else {
    server.listen(port, "0.0.0.0", () =>
        console.log(`mock gluster-block-apid${dev ? " and the plugin" : ""} on http://localhost:${port}/` +
                    `${dev ? "gluster-block/index.html" : ""}`));
}
