#!/usr/bin/env node
//
// Copyright (c) 2026 gluster-block contributors
// This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
//
// Build of the Cockpit plugin into dist/:
//   node build.mjs           index.js, index.css, fonts, index.html, manifest.json, po.<lang>.js
//   node build.mjs --watch   the same, again on every change
//   node build.mjs --pot     po/cockpit-gluster-block.pot from the _("...") of src/
//
// Translations: po/<lang>.po, standard gettext files; Cockpit serves "po.js"
// of the package as po.<lang>.js of the language of the user.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const TOP = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(TOP, "src");
const DIST = path.join(TOP, process.env.DIST || "dist");
const PO = path.join(TOP, "po");
const args = new Set(process.argv.slice(2));

// msgids of _("...") and N_("...") in the sources, in order of appearance
export function extractStrings(dir = SRC) {
    const found = new Map();
    const re = /\bN?_\(\s*("(?:[^"\\]|\\.)*")\s*\)/g;
    for (const f of fs.readdirSync(dir, { recursive: true }).sort()) {
        if (!/\.(js|jsx)$/.test(f))
            continue;
        const text = fs.readFileSync(path.join(dir, f), "utf8");
        for (const m of text.matchAll(re)) {
            const id = JSON.parse(m[1]);
            if (!found.has(id))
                found.set(id, `src/${f}:${text.slice(0, m.index).split("\n").length}`);
        }
    }
    return found;
}

// msgid -> msgstr of a .po file (no plurals, no contexts: the plugin uses none)
export function parsePo(text) {
    const out = {};
    const unq = s => JSON.parse(s);
    let id = null, str = null, key = null;
    const flush = () => {
        if (id !== null && str)
            out[id] = str;
        id = str = key = null;
    };
    for (const raw of text.split("\n")) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) {
            if (!line)
                flush();
            continue;
        }
        let m;
        if ((m = line.match(/^msgid\s+(".*")$/))) {
            flush();
            id = unq(m[1]);
            key = "id";
        } else if ((m = line.match(/^msgstr\s+(".*")$/))) {
            str = unq(m[1]);
            key = "str";
        } else if (/^".*"$/.test(line)) {
            if (key === "id")
                id += unq(line);
            else if (key === "str")
                str += unq(line);
        }
    }
    flush();
    delete out[""];
    return out;
}

const PLURALS = {
    ru: "(n % 10 == 1 && n % 100 != 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 1 : 2)",
};

function writePo() {
    for (const f of fs.existsSync(PO) ? fs.readdirSync(PO) : []) {
        const m = f.match(/^([a-zA-Z_]+)\.po$/);
        if (!m)
            continue;
        const lang = m[1];
        const strings = parsePo(fs.readFileSync(path.join(PO, f), "utf8"));
        const locale = { "": { language: lang, "language-direction": "ltr" } };
        for (const [id, str] of Object.entries(strings))
            locale[id] = [null, str];
        const plural = PLURALS[lang] || "(n != 1 ? 1 : 0)";
        const js = `cockpit.locale(${JSON.stringify(locale)});\n` +
            `cockpit.locale({ "": { "plural-forms": function(n) { return ${plural}; } } });\n`;
        fs.writeFileSync(path.join(DIST, `po.${lang}.js`), js);
    }
    // English: no translations, po.js must still load
    fs.writeFileSync(path.join(DIST, "po.js"), "");
}

function writePot() {
    const out = ['# Translations of cockpit-gluster-block.', 'msgid ""', 'msgstr ""',
                 '"Content-Type: text/plain; charset=UTF-8\\n"', ""];
    for (const [id, where] of extractStrings())
        out.push(`#: ${where}`, `msgid ${JSON.stringify(id)}`, 'msgstr ""', "");
    fs.mkdirSync(PO, { recursive: true });
    fs.writeFileSync(path.join(PO, "cockpit-gluster-block.pot"), out.join("\n"));
    console.log(`po/cockpit-gluster-block.pot: ${extractStrings().size} strings`);
}

const copyStatic = {
    name: "static",
    setup(build) {
        build.onEnd(result => {
            if (result.errors.length)
                return;
            for (const f of ["index.html", "manifest.json"])
                fs.copyFileSync(path.join(SRC, f), path.join(DIST, f));
            writePo();
            console.log(`${new Date().toLocaleTimeString()} built ${path.relative(TOP, DIST)}/`);
        });
    },
};

const options = {
    entryPoints: [path.join(SRC, "index.jsx")],
    outdir: DIST,
    bundle: true,
    minify: !args.has("--watch"),
    sourcemap: "linked",
    target: ["es2020"],
    format: "iife",
    jsx: "automatic",
    legalComments: "external",
    loader: { ".woff": "file", ".woff2": "file", ".ttf": "file", ".svg": "file", ".png": "file", ".jpg": "file" },
    assetNames: "assets/[name]-[hash]",
    logLevel: "warning",
    plugins: [copyStatic],
};

if (args.has("--pot")) {
    writePot();
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
    /* empty dist/ but keep the directory: containers and links point to it */
    fs.mkdirSync(DIST, { recursive: true });
    for (const f of fs.readdirSync(DIST))
        fs.rmSync(path.join(DIST, f), { recursive: true, force: true });
    if (args.has("--watch")) {
        const ctx = await esbuild.context(options);
        await ctx.watch();
    } else {
        await esbuild.build(options);
    }
}
