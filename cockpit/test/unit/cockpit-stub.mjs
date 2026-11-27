// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// The part of the cockpit global that src/util.js and src/api.js use, for node.

globalThis.cockpit = {
    language: "en",
    gettext: s => s,
    format: (fmt, ...args) => String(fmt).replace(/\$(\d+)/g, (m, i) => (args[i] !== undefined ? String(args[i]) : m)),
};
