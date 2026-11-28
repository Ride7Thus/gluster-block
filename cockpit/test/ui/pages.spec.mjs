// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// Every page in the scenarios of the mock: it renders, shows what the
// scenario is about, logs no JavaScript error; a screenshot of each goes to
// test-results/screenshots/<lang>/<theme>/<scenario>/<form>.png for review
// (shots.mjs).

import { expect, test } from "@playwright/test";

import { shot as takeShot } from "./shots.mjs";
const RUNS = [
    ...["healthy", "big", "wide", "host-down", "maintenance", "mixed-versions", "errors", "slow", "apid-down"]
        .map(s => ({ scenario: s, lang: "en", theme: "light" })),
    { scenario: "healthy", lang: "ru", theme: "light" },
    { scenario: "host-down", lang: "ru", theme: "light" },
    { scenario: "healthy", lang: "en", theme: "dark" },
    { scenario: "maintenance", lang: "ru", theme: "dark" },
    { scenario: "wide", lang: "ru", theme: "dark" },
];

for (const run of RUNS) {
    const name = `${run.scenario}-${run.lang}-${run.theme}`;

    test(name, async ({ page, context }) => {
        const errors = [];
        page.on("pageerror", e => errors.push(String(e)));
        page.on("console", m => {
            /* failed API requests of the error scenarios are expected */
            if (m.type() === "error" && !/Failed to load resource/.test(m.text()))
                errors.push(m.text());
        });
        await context.addCookies([{ name: "CockpitLang", value: run.lang, url: "http://127.0.0.1:8089" }]);
        await context.addInitScript(([theme, scenario]) => {
            localStorage.setItem("shell:style", theme);
            localStorage.setItem("gb-dev-scenario", scenario);
        }, [run.theme, run.scenario]);

        const shot = form => takeShot(page, run, form);
        const slow = run.scenario === "slow" ? 15000 : 5000;

        await page.goto(`/gluster-block/index.html?scenario=${run.scenario}#/`);
        if (run.scenario === "apid-down") {
            await expect(page.getByText(/gluster-block-apid/).first()).toBeVisible({ timeout: slow });
            await shot("unavailable");
            expect(errors).toEqual([]);
            return;
        }
        /* PatternFly tables have the role grid */
        await expect(page.locator("table").first()).toBeVisible({ timeout: slow });
        await expect(page.getByRole("button", { name: "vmstore" })).toBeVisible();
        await shot("volumes");
        /* the Space column switches between bars and text */
        const spaceHeader = page.locator("thead button.gb-th-toggle");
        await spaceHeader.click();
        await shot("volumes-text");
        await spaceHeader.click();

        await page.getByRole("button", { name: "vmstore" }).click();
        await expect(page.getByRole("tab").first()).toBeVisible({ timeout: slow });
        await page.waitForTimeout(run.scenario === "slow" ? 6000 : 500);
        await shot("blocks");
        /* the expand toggle of the first row */
        const expand = () => page.locator("tbody td.pf-v5-c-table__toggle button").first().click({ timeout: 10000 });
        if (run.scenario !== "errors") {
            await expand();
            await page.waitForTimeout(run.scenario === "slow" ? 6000 : 500);
            await shot("block-details");
            if (run.scenario === "healthy" || run.scenario === "wide") {
                /* samples every 5 s while a block is open: the throughput over time */
                await page.waitForTimeout(25000);
                const chart = page.locator("svg.gb-colchart").first();
                const box = await chart.boundingBox();
                await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
                await shot("block-throughput");
            }
        }

        /* tabs by click, as a user does: the samples of the page stay */
        await page.getByRole("tab").nth(1).click();
        await page.waitForTimeout(run.scenario === "slow" ? 6000 : 500);
        await shot("hosts");
        if (run.scenario !== "errors") {
            await expand();
            await page.waitForTimeout(run.scenario === "slow" ? 6000 : 500);
            await shot("host-paths");
            /* the I/O column of the paths switches between charts and numbers */
            const ioHeader = page.locator("thead button.gb-th-toggle");
            await ioHeader.click();
            await shot("host-paths-text");
            await ioHeader.click();
        }

        /* the second view of a tab: its menu on hover */
        const view = async (tab, key) => {
            await page.locator(`[data-tab="${tab}"]`).hover();
            await expect(page.locator(`#gb-view-${key}`)).toBeVisible();
            if (run.scenario === "healthy" && run.lang === "en" && run.theme === "light")
                await shot(`menu-${tab}`);
            await page.locator(`#gb-view-${key}`).click();
            await expect(page.locator(".gb-tab-menu")).toHaveCount(0);
        };

        await view("hosts", "paths");
        await page.waitForTimeout(run.scenario === "slow" ? 6000 : 500);
        await shot("paths");

        /* metrics: two writes of the tcmu-runner file (every 5 s in the mock) for rates */
        await view("blocks", "metrics");
        const rates = ["healthy", "host-down", "wide"].includes(run.scenario);
        await page.waitForTimeout(rates ? 12000 : run.scenario === "slow" ? 6000 : 1000);
        await shot("metrics");
        if (run.scenario === "mixed-versions") {
            await page.locator(".gb-host-select select").selectOption("192.168.10.13");
            await page.waitForTimeout(1000);
            await shot("metrics-old-host");
        }

        await page.getByRole("tab").nth(2).click();
        await page.waitForTimeout(run.scenario === "slow" ? 6000 : 500);
        await shot("operations");

        expect(errors).toEqual([]);
    });
}
