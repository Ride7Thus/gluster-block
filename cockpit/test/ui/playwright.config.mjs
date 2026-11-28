// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// UI smoke test and screenshots against the level 1 stand (the mock apid);
// run in the Playwright container: make screenshots.

import { defineConfig } from "@playwright/test";

const PORT = 8089;

export default defineConfig({
    testDir: ".",
    outputDir: "../../test-results/playwright",
    timeout: 120000,
    workers: 2,
    reporter: [["list"]],
    use: {
        baseURL: `http://127.0.0.1:${PORT}`,
        viewport: { width: 1280, height: 900 },
        browserName: "chromium",
    },
    webServer: {
        command: `node test/mock-apid/server.mjs --dev --port ${PORT}`,
        cwd: "../..",
        url: `http://127.0.0.1:${PORT}/gluster-block/index.html`,
        reuseExistingServer: false,
    },
});
