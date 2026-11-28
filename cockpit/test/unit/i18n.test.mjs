// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// Every string of the sources has a translation, placeholders match.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { extractStrings, parsePo } from "../../build.mjs";

const PO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "po");
const placeholders = s => (s.match(/\$\d+/g) || []).sort().join(",");

for (const f of fs.readdirSync(PO).filter(f => f.endsWith(".po"))) {
    test(`translations of ${f} are complete`, () => {
        const strings = parsePo(fs.readFileSync(path.join(PO, f), "utf8"));
        const missing = [];
        for (const [id, where] of extractStrings()) {
            if (!strings[id])
                missing.push(`${where}: ${JSON.stringify(id)}`);
            else
                assert.equal(placeholders(strings[id]), placeholders(id), `placeholders of ${JSON.stringify(id)}`);
        }
        assert.deepEqual(missing, [], `untranslated in ${f}, run 'npm run pot' and translate`);
    });
}
