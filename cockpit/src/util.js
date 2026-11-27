/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * Small helpers without React, shared with the unit tests.
 */

/* global cockpit */

export const _ = s => cockpit.gettext(s);

/* text of a msgid that only marks a string for the translations */
export const N_ = s => s;

/* "$0 of $1": cockpit.format() */
export const format = (fmt, ...args) => cockpit.format(fmt, ...args);

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];

/* 16777216 -> "16 MiB", 1610612736 -> "1.5 GiB" */
export function formatBytes(bytes) {
    if (bytes === null || bytes === undefined)
        return "—";
    let n = Number(bytes);
    let u = 0;
    while (n >= 1024 && u < UNITS.length - 1) {
        n /= 1024;
        u++;
    }
    const text = n >= 100 || Number.isInteger(n) ? n.toFixed(0) : n.toFixed(1).replace(/\.0$/, "");
    return `${text} ${UNITS[u]}`;
}

/* unix time -> local date and time, "—" for none */
export function formatTime(sec) {
    if (!sec)
        return "—";
    return new Date(sec * 1000).toLocaleString(cockpit.language || undefined);
}

/* seconds -> "1 h 5 min", "42 s" */
export function formatDuration(sec) {
    if (sec === null || sec === undefined)
        return "—";
    const s = Math.max(0, Math.round(sec));
    if (s < 60)
        return format(_("$0 s"), s);
    if (s < 3600)
        return format(_("$0 min $1 s"), Math.floor(s / 60), s % 60);
    return format(_("$0 h $1 min"), Math.floor(s / 3600), Math.floor((s % 3600) / 60));
}

/* the major version of the API the plugin was written for */
export const API_MAJOR = 1;

export function apiCompatible(version) {
    const major = parseInt(String(version?.api_version || "").split(".")[0], 10);
    return major === API_MAJOR;
}

/* features of /version (with ?volume=: what all hosts of it support) */
export function hasFeature(version, name) {
    return Boolean(version?.features?.includes(name));
}
