/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * Stand-in of Cockpit's base1/cockpit.js for the level 1 stand (make dev):
 * the part of the API the plugin uses, cockpit.http() as fetch() to the mock
 * apid, and a small dev bar: scenario, language, theme. Never shipped.
 */

(function () {
    "use strict";

    const store = {
        get: (k, d) => localStorage.getItem(k) || d,
        set: (k, v) => localStorage.setItem(k, v),
    };
    const scenario = new URLSearchParams(location.search).get("scenario") || store.get("gb-dev-scenario", "healthy");
    store.set("gb-dev-scenario", scenario);
    /* the changes of the mock are kept per session: the UI tests have their own */
    const session = new URLSearchParams(location.search).get("session") || "";
    const lang = (document.cookie.match(/(?:^|; )CockpitLang=([^;]*)/) || [])[1] || "en";

    const listeners = {};
    const strings = {};

    function emit(name) {
        (listeners[name] || []).forEach(fn => fn());
    }

    function parseHash() {
        const h = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
        const [p, q] = h.split("?");
        return {
            path: (p || "").split("/").filter(Boolean),
            options: Object.fromEntries(new URLSearchParams(q || "")),
        };
    }

    class HttpError extends Error {
        constructor(status, reason, message) {
            super(message || reason);
            this.status = status;
            this.reason = reason;
            this.problem = null;
        }
    }

    window.cockpit = {
        language: lang,
        transport: { host: "localhost" },

        gettext(s) {
            return strings[s] || s;
        },
        ngettext(s, p, n) {
            return n === 1 ? this.gettext(s) : this.gettext(p);
        },
        locale(po) {
            for (const [k, v] of Object.entries(po))
                if (k && Array.isArray(v))
                    strings[k] = v[1];
        },
        translate() {},
        format(fmt, ...args) {
            return String(fmt).replace(/\$(\d+)/g, (m, i) => (args[i] !== undefined ? String(args[i]) : m));
        },

        location: {
            get path() {
                return parseHash().path;
            },
            get options() {
                return parseHash().options;
            },
            go(p, options) {
                const q = options && Object.keys(options).length ? "?" + new URLSearchParams(options) : "";
                location.hash = "/" + p.map(encodeURIComponent).join("/") + q;
            },
        },

        addEventListener(name, fn) {
            (listeners[name] = listeners[name] || []).push(fn);
        },
        removeEventListener(name, fn) {
            listeners[name] = (listeners[name] || []).filter(f => f !== fn);
        },

        http(opts) {
            return {
                async request({ method, path, params, body, headers }) {
                    const q = params ? "?" + new URLSearchParams(params) : "";
                    const r = await fetch(path + q, {
                        method,
                        body: body || undefined,
                        headers: Object.assign({ "X-GB-Scenario": scenario, "X-GB-Session": session }, headers || {}),
                    });
                    const text = await r.text();
                    const problem = r.headers.get("X-GB-Problem");
                    if (problem) {
                        /* like the bridge without the unix socket */
                        const e = new Error(`${opts.unix}: No such file or directory`);
                        e.problem = problem;
                        throw e;
                    }
                    if (r.status >= 200 && r.status <= 299)
                        return text;
                    throw new HttpError(r.status, r.statusText, text);
                },
            };
        },
    };

    window.addEventListener("hashchange", () => emit("locationchanged"));

    /* the dev bar, bottom right */
    function devBar() {
        const bar = document.createElement("div");
        bar.id = "gb-devbar";
        bar.style.cssText = "position:fixed;right:8px;bottom:8px;z-index:9999;background:#151515;color:#fff;" +
            "font:12px sans-serif;padding:6px 8px;border-radius:4px;opacity:.85";
        const scenarios = ["healthy", "big", "wide", "host-down", "maintenance", "mixed-versions", "errors", "slow", "apid-down"];
        bar.innerHTML = "dev: " +
            `<select id="gb-dev-scenario">${scenarios.map(s => `<option${s === scenario ? " selected" : ""}>${s}</option>`).join("")}</select> ` +
            `<select id="gb-dev-lang"><option${lang === "en" ? " selected" : ""}>en</option><option${lang === "ru" ? " selected" : ""}>ru</option></select> ` +
            `<select id="gb-dev-theme">${["auto", "light", "dark"].map(t => `<option${t === store.get("shell:style", "auto") ? " selected" : ""}>${t}</option>`).join("")}</select>`;
        document.body.appendChild(bar);
        bar.querySelector("#gb-dev-scenario").onchange = e => {
            store.set("gb-dev-scenario", e.target.value);
            const u = new URL(location.href);
            u.searchParams.set("scenario", e.target.value);
            location.href = u.toString();
        };
        bar.querySelector("#gb-dev-lang").onchange = e => {
            document.cookie = `CockpitLang=${e.target.value}; path=/`;
            location.reload();
        };
        bar.querySelector("#gb-dev-theme").onchange = e => {
            store.set("shell:style", e.target.value);
            window.dispatchEvent(new Event("cockpit-style"));
        };
    }

    if (document.readyState === "loading")
        document.addEventListener("DOMContentLoaded", devBar);
    else
        devBar();
})();
