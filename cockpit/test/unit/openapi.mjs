// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// The schemas of docs/api/openapi.yaml as strict JSON schemas, like
// tests/functional/gbtest.py does: nullable -> null type, allOf merged,
// objects without additionalProperties get additionalProperties: false.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Ajv from "ajv";
import YAML from "yaml";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const OPENAPI_FILE = process.env.GB_OPENAPI || path.join(HERE, "..", "..", "..", "docs", "api", "openapi.yaml");
export const OPENAPI = YAML.parse(fs.readFileSync(OPENAPI_FILE, "utf8"));

function resolve(node) {
    if (Array.isArray(node))
        return node.map(resolve);
    if (node && typeof node === "object") {
        if (node.$ref) {
            let t = OPENAPI;
            for (const p of node.$ref.replace(/^#\//, "").split("/"))
                t = t[p];
            return resolve(structuredClone(t));
        }
        return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, resolve(v)]));
    }
    return node;
}

function convert(s) {
    if (Array.isArray(s))
        return s.map(convert);
    if (!s || typeof s !== "object")
        return s;
    s = { ...s };
    if (s.allOf) {
        const parts = s.allOf.map(convert);
        if (!parts.every(p => p.type === "object" || (Array.isArray(p.type) && p.type.includes("object"))))
            return s;
        const out = { type: s.nullable ? ["object", "null"] : "object", properties: {}, required: [],
                      additionalProperties: false };
        for (const p of parts) {
            Object.assign(out.properties, p.properties || {});
            for (const r of p.required || [])
                if (!out.required.includes(r))
                    out.required.push(r);
            if (p.additionalProperties === true)
                out.additionalProperties = true;
        }
        return out;
    }
    for (const k of ["example", "description", "format"])
        delete s[k];
    if (s.properties) {
        s.properties = Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, convert(v)]));
        if (s.additionalProperties === undefined)
            s.additionalProperties = false;
    }
    if (s.items)
        s.items = convert(s.items);
    if (s.nullable) {
        delete s.nullable;
        if (typeof s.type === "string")
            s.type = [s.type, "null"];
        if (s.enum && !s.enum.includes(null))
            s.enum = [...s.enum, null];
    }
    return s;
}

const SCHEMAS = resolve(OPENAPI.components.schemas);
const ajv = new Ajv({ strict: false, allErrors: true });
const cache = new Map();

/* null when @doc follows schema @name of the contract, else the errors */
export function validate(doc, name) {
    if (!cache.has(name))
        cache.set(name, ajv.compile(convert(SCHEMAS[name])));
    const v = cache.get(name);
    return v(doc) ? null : ajv.errorsText(v.errors);
}

/* which schema the answer of GET @segs with @status follows */
export function schemaOf(segs, status) {
    if (status >= 400)
        return "Error";
    const s = segs[0] === "api" ? segs.slice(2) : segs;
    if (segs[0] === "healthz" || s[0] === "healthz")
        return "Health";
    if (s.length === 0)
        return "Index";
    if (s[0] === "version")
        return "Version";
    if (s.length === 1)
        return "VolumeList";
    if (s.length === 2)
        return "Volume";
    const kind = s[2], one = s.length === 4;
    if (kind === "blocks")
        return one ? "Block" : "BlockList";
    if (kind === "hosts" && s[4] === "metrics")
        return "HostMetrics";
    if (kind === "hosts")
        return one ? "HostDetail" : "HostList";
    if (kind === "operations")
        return one ? "OperationDetail" : "OperationList";
    throw new Error(`no schema for ${segs.join("/")}`);
}
