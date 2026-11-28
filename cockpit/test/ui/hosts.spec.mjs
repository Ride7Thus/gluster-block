// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// Prio paths and maintenance against the mock: the matrix of paths, a
// rebalance (plan, then run), moving one prio path, a host into maintenance
// and back, a refused start and what force asks. Screenshots go to
// test-results/screenshots/<lang>/<theme>/<scenario>/<step>.png; every run
// has its own session of changes in the mock.

import { expect, test } from "@playwright/test";

import { shot as takeShot } from "./shots.mjs";
const RUNS = [
    { scenario: "wide", lang: "en", theme: "light" },
    { scenario: "wide", lang: "ru", theme: "dark" },
];

const modal = page => page.locator(".pf-v5-c-modal-box");
const go = page => modal(page).locator(".pf-v5-c-modal-box__footer button").first();
const success = page => modal(page).locator(".pf-v5-c-alert.pf-m-success");

async function hostMenu(page, host, item) {
    await page.locator("tbody tr", { hasText: host }).first().locator("td.pf-v5-c-table__action button").click();
    /* the menu of the tab closes once the pointer left the tab: not its items */
    await expect(page.locator(".gb-tab-menu")).toHaveCount(0);
    await page.locator(".pf-v5-c-menu__item").nth(item).click();
    await expect(modal(page)).toBeVisible();
}

for (const run of RUNS) {
    const name = `${run.scenario}-${run.lang}-${run.theme}`;

    test(`hosts ${name}`, async ({ page, context }) => {
        test.setTimeout(180000);
        const errors = [];
        page.on("pageerror", e => errors.push(String(e)));
        page.on("console", m => {
            if (m.type() === "error" && !/Failed to load resource/.test(m.text()))
                errors.push(m.text());
        });
        await context.addCookies([{ name: "CockpitLang", value: run.lang, url: "http://127.0.0.1:8089" }]);
        await context.addInitScript(([theme, scenario]) => {
            localStorage.setItem("shell:style", theme);
            localStorage.setItem("gb-dev-scenario", scenario);
        }, [run.theme, run.scenario]);
        const shot = form => takeShot(page, run, form);
        const session = `hosts-${name}-${Date.now()}`;
        const base = `/gluster-block/index.html?scenario=${run.scenario}&session=${session}`;

        /* the matrix, a rebalance: the plan first */
        await page.goto(`${base}#/vmstore?tab=paths`);
        await expect(page.locator("table.gb-matrix")).toBeVisible({ timeout: 10000 });
        await page.waitForTimeout(1000);
        await shot("paths-before-rebalance");
        await page.locator("#gb-rebalance").click();
        await expect(modal(page).locator("table").first()).toBeVisible({ timeout: 10000 });
        await shot("rebalance-plan");
        await go(page).click();
        await expect(modal(page).locator(".pf-v5-c-progress")).toBeVisible();
        await shot("rebalance-progress");
        await expect(success(page)).toBeVisible({ timeout: 20000 });
        await modal(page).locator(".pf-v5-c-modal-box__footer button").first().click();
        await page.waitForTimeout(1500);
        await shot("paths-after");

        /* one prio path, from a cell of the matrix */
        await page.locator(".gb-matrix button.pf-v5-c-label__content").first().click();
        await expect(modal(page)).toBeVisible();
        await shot("prio");
        await go(page).click();
        await expect(modal(page).locator(".pf-v5-c-alert.pf-m-success")).toBeVisible({ timeout: 10000 });
        await shot("prio-done");
        await modal(page).locator(".pf-v5-c-modal-box__footer button").first().click();

        /* maintenance of the last host and back */
        await page.getByRole("tab").nth(1).click();
        await expect(page.locator("tbody tr", { hasText: "192.168.10.15" }).first()).toBeVisible();
        await hostMenu(page, "192.168.10.15", 0);
        await page.waitForTimeout(500);
        await shot("maint-start");
        await go(page).click();
        await expect(modal(page).locator(".pf-v5-c-progress")).toBeVisible();
        await page.waitForTimeout(1500);
        await shot("maint-progress");
        await expect(success(page)).toBeVisible({ timeout: 30000 });
        await shot("maint-done");
        await modal(page).locator(".pf-v5-c-modal-box__footer button").first().click();
        await page.waitForTimeout(1500);
        await shot("hosts-maint");
        await hostMenu(page, "192.168.10.15", 0);
        await shot("maint-stop");
        await go(page).click();
        await expect(success(page)).toBeVisible({ timeout: 20000 });
        await modal(page).locator(".pf-v5-c-modal-box__footer button").first().click();

        /* the first host has the only path of a block: refused, force asks first */
        await hostMenu(page, "192.168.10.11", 0);
        await go(page).click();
        await expect(modal(page).locator(".pf-v5-c-alert.pf-m-danger")).toBeVisible({ timeout: 10000 });
        await shot("maint-refused");
        await page.locator("#gb-maint-force").check();
        await go(page).click();
        await expect(modal(page).locator(".gb-pre")).toBeVisible({ timeout: 10000 });
        await shot("maint-confirm");

        expect(errors).toEqual([]);
    });
}
