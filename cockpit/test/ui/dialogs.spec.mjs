// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// The dialogs that change block devices, against the mock: create (with
// the checks of the input and the confirmation of a thin block on a
// dispersed volume), resize (grow, the warning of a shrink), delete; each
// with its progress until the operation ends. Screenshots go to
// test-results/screenshots/<lang>/<theme>/<scenario>/<step>.png. Every run
// has its own session of changes in the mock.

import { expect, test } from "@playwright/test";

import { shotPath, shot as takeShot } from "./shots.mjs";
const RUNS = [
    { scenario: "wide", lang: "en", theme: "light" },
    { scenario: "wide", lang: "ru", theme: "dark" },
];

async function setup(page, context, run, errors) {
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
}

const modal = page => page.locator(".pf-v5-c-modal-box");
/* the first button of the dialog footer: create, resize, delete, create anyway */
const go = page => modal(page).locator(".pf-v5-c-modal-box__footer button").first();
const rowMenu = async (page, block, item) => {
    await page.locator("tbody tr", { hasText: block }).first().locator("td.pf-v5-c-table__action button").click();
    /* the menu of a tab closes once the pointer left the tab: not its items */
    await expect(page.locator(".gb-tab-menu")).toHaveCount(0);
    await page.locator(".pf-v5-c-menu__item").nth(item).click();
    await expect(modal(page)).toBeVisible();
};

for (const run of RUNS) {
    const name = `${run.scenario}-${run.lang}-${run.theme}`;

    test(`dialogs ${name}`, async ({ page, context }) => {
        test.setTimeout(180000);
        const errors = [];
        await setup(page, context, run, errors);
        const shot = form => takeShot(page, run, form);
        const session = `dialogs-${name}-${Date.now()}`;
        await page.goto(`/gluster-block/index.html?scenario=${run.scenario}&session=${session}#/vmstore`);
        await expect(page.locator("#gb-create-block")).toBeVisible({ timeout: 10000 });

        /* create: the checks of the input first */
        await page.locator("#gb-create-block").click();
        await expect(modal(page)).toBeVisible();
        await shot("create");
        await go(page).click();
        await expect(modal(page).locator(".pf-m-error").first()).toBeVisible();
        await shot("create-invalid");
        await page.locator("#gb-create-name").fill("new-disk");
        await page.locator("#gb-create-size").fill("20");
        await page.locator("#gb-create-thin").check();
        await modal(page).locator(".pf-v5-c-expandable-section__toggle").click();
        await page.locator("#gb-create-iot").fill("30");
        await shot("create-filled");
        /* a thin block on a dispersed volume: gluster-blockd asks */
        await go(page).click();
        await expect(modal(page).locator(".gb-pre")).toBeVisible();
        await shot("create-confirm");
        await go(page).click();
        await expect(modal(page).locator(".pf-v5-c-progress")).toBeVisible();
        await page.waitForTimeout(1500);
        await shot("create-progress");
        await expect(modal(page).locator(".pf-v5-c-alert.pf-m-success")).toBeVisible({ timeout: 15000 });
        await shot("create-done");
        await modal(page).locator(".pf-v5-c-modal-box__footer button").first().click();
        await expect(page.locator("tbody tr", { hasText: "new-disk" }).first()).toBeVisible({ timeout: 15000 });

        /* resize: a shrink warns and needs the check box, then grow */
        await rowMenu(page, "new-disk", 0);
        await page.locator("#gb-resize-size").fill("10");
        await expect(go(page)).toBeDisabled();
        await shot("resize-shrink");
        await page.locator("#gb-resize-size").fill("40");
        await shot("resize");
        await go(page).click();
        await expect(modal(page).locator(".pf-v5-c-progress")).toBeVisible();
        await page.waitForTimeout(2500);
        await shot("resize-progress");
        /* the blocks list shows the running operation on its block */
        await expect(modal(page).locator(".pf-v5-c-alert.pf-m-success")).toBeVisible({ timeout: 25000 });
        await shot("resize-done");
        await modal(page).locator(".pf-v5-c-modal-box__footer button").first().click();

        /* delete: a block with initiators, the name typed to confirm */
        await rowMenu(page, "backup", 1);
        await expect(go(page)).toBeDisabled();
        await shot("delete");
        await page.locator("#gb-delete-name").fill("backup");
        await expect(go(page)).toBeEnabled();
        await go(page).click();
        await expect(modal(page).locator(".pf-v5-c-progress")).toBeVisible();
        await modal(page).locator(".pf-v5-c-modal-box__footer button").first().click();
        /* closed while it runs: the row tells it */
        await page.waitForTimeout(1500);
        await shot("delete-running");
        await expect(page.locator("tbody tr", { hasText: "backup" })).toHaveCount(0, { timeout: 25000 });
        await shot("blocks-after");

        expect(errors).toEqual([]);
    });
}

/* another operation runs on the volume: the changes wait */
test("dialogs busy volume", async ({ page, context }) => {
    const errors = [];
    const run = { scenario: "wide", lang: "en", theme: "light" };
    await setup(page, context, run, errors);
    await page.goto(`/gluster-block/index.html?scenario=${run.scenario}&session=busy-${Date.now()}#/vmstore`);
    await expect(page.locator("#gb-create-block")).toBeVisible({ timeout: 10000 });
    /* a full create takes a while */
    await page.locator("#gb-create-block").click();
    await page.locator("#gb-create-name").fill("long-one");
    await page.locator("#gb-create-size").fill("100");
    await go(page).click();
    await expect(modal(page).locator(".pf-v5-c-progress")).toBeVisible();
    await modal(page).locator(".pf-v5-c-modal-box__footer button").first().click();
    await expect(page.locator("#gb-create-block")).toHaveAttribute("aria-disabled", "true", { timeout: 10000 });
    await page.locator("#gb-create-block").hover();
    await expect(page.locator(".pf-v5-c-tooltip")).toBeVisible();
    await page.screenshot({ path: shotPath(run, "busy"), fullPage: true });
    expect(errors).toEqual([]);
});
