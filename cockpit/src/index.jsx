/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 */

/* global cockpit */

import "@patternfly/patternfly/patternfly.css";
import "@patternfly/patternfly/patternfly-addons.css";
import "./app.css";

import React from "react";
import { createRoot } from "react-dom/client";

import { App } from "./app.jsx";

/* the dark theme of Cockpit: "shell:style" is auto, light or dark */
function applyTheme() {
    let style = "auto";
    try {
        style = localStorage.getItem("shell:style") || "auto";
    } catch (e) {
        /* no storage */
    }
    const dark = style === "dark" ||
        (style === "auto" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("pf-v5-theme-dark", Boolean(dark));
}

applyTheme();
window.addEventListener("storage", e => {
    if (e.key === "shell:style")
        applyTheme();
});
window.addEventListener("cockpit-style", applyTheme);
window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", applyTheme);

/* index.js loads in <head>: render once the body is there */
document.addEventListener("DOMContentLoaded", () => {
    document.documentElement.lang = cockpit.language || "en";
    cockpit.translate?.();
    createRoot(document.getElementById("app")).render(<App />);
});
