/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * Client of the HTTP API v1 of gluster-block-apid (docs/api/openapi.yaml)
 * on its unix socket, through the Cockpit bridge as superuser: the socket is
 * root only. No React here, the unit tests use it.
 */

/* global cockpit */

export const API_SOCKET = "/run/gluster-block/api.sock";
const PREFIX = "/api/v1";

export class ApiError extends Error {
    constructor(status, code, message, errno) {
        super(message || code);
        this.status = status;     /* HTTP status, 0 when there was no answer */
        this.code = code;         /* error.code of the API, or one of ours */
        this.errno = errno || 0;
    }
}

let channel = null;

function http() {
    if (!channel)
        channel = cockpit.http({ unix: API_SOCKET, superuser: "require" });
    return channel;
}

/* for the tests: another transport */
export function setHttp(h) {
    channel = h;
}

/*
 * The error of cockpit.http: an HTTP status with the body of the API, or a
 * problem of the bridge (no socket: apid not running; access-denied: the
 * user is no administrator).
 */
export function toApiError(ex, body) {
    if (ex instanceof ApiError)
        return ex;
    const status = ex?.status || 0;
    const text = typeof body === "string" && body ? body : ex?.message;
    if (status && text) {
        try {
            const doc = JSON.parse(text);
            if (doc?.error?.code)
                return new ApiError(status, doc.error.code, doc.error.message, doc.error.errno);
        } catch (e) {
            /* not JSON: a proxy or the bridge answered */
        }
    }
    if (!status) {
        const problem = ex?.problem || "";
        if (problem === "access-denied" || problem === "authentication-failed")
            return new ApiError(0, "access_denied", ex?.message || problem);
        if (problem === "not-found" || problem === "no-such-file" ||
                problem === "connection-refused" || /ENOENT|ECONNREFUSED|No such file|refused/.test(ex?.message || ""))
            return new ApiError(0, "apid_unavailable", ex?.message || problem);
        return new ApiError(0, problem || "transport_error", ex?.message || String(ex));
    }
    return new ApiError(status, "http_error", ex?.reason || ex?.message || String(status));
}

export async function request(method, path, body, params) {
    const options = {
        method,
        path: PREFIX + path,
        headers: body !== undefined ? { "Content-Type": "application/json" } : {},
        body: body !== undefined ? JSON.stringify(body) : "",
    };
    if (params)
        options.params = params;
    let text;
    try {
        text = await http().request(options);
    } catch (ex) {
        throw toApiError(ex, ex?.body);
    }
    if (!text)
        return null;          /* 204 */
    try {
        return JSON.parse(text);
    } catch (e) {
        throw new ApiError(502, "bad_answer", "the answer of gluster-block-apid is no JSON");
    }
}

const enc = encodeURIComponent;

export const api = {
    version: volume => request("GET", "/version", undefined, volume ? { volume } : undefined),
    volumes: refresh => request("GET", "/volumes", undefined, refresh ? { refresh: "1" } : undefined),
    volume: name => request("GET", `/volumes/${enc(name)}`),
    blocks: (volume, detail) => request("GET", `/volumes/${enc(volume)}/blocks`, undefined,
                                        detail ? { detail: "1" } : undefined),
    block: (volume, block) => request("GET", `/volumes/${enc(volume)}/blocks/${enc(block)}`),
    hosts: volume => request("GET", `/volumes/${enc(volume)}/hosts`),
    host: (volume, host) => request("GET", `/volumes/${enc(volume)}/hosts/${enc(host)}`),
    operations: volume => request("GET", `/volumes/${enc(volume)}/operations`),
    operation: (volume, id) => request("GET", `/volumes/${enc(volume)}/operations/${enc(id)}`),
};
