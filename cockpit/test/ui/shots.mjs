// Copyright (c) 2026 gluster-block contributors, GPL-2.0-only OR LGPL-3.0-or-later
//
// Where the screenshots of the UI tests go, for the review:
//
//   test-results/screenshots/<lang>/<theme>/<scenario>/<form>.png
//
// e.g. ru/dark/host-down/metrics.png: all forms of one scenario together,
// per language and theme.

export const SHOTS = "test-results/screenshots";

export function shotPath(run, form) {
    return `${SHOTS}/${run.lang}/${run.theme}/${run.scenario}/${form}.png`;
}

/* a screenshot of the whole page as @form, after the page settled */
export async function shot(page, run, form) {
    await page.waitForTimeout(300);
    await page.screenshot({ path: shotPath(run, form), fullPage: true });
}
