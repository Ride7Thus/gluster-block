/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * The I/O counters of LIO (MB read and written, per host and block) as
 * gluster-block-apid reports them, and their samples from the moment the
 * page was opened, per block and per host of a volume. The samples live in
 * the page: switching tabs keeps them, opening the page again starts anew.
 */

import { useEffect, useMemo, useState } from "react";

import { api } from "./api.js";
import { usePoll } from "./hooks.js";

export const SAMPLES_KEPT = 90;
export const POLL_FAST_MS = 5000;

/* volume -> { blocks: {name: [..]}, hosts: {addr: [..]}, paths: {addr: {name: [..]}} } */
const HISTORY = {};

/*
 * The paths of every block: the state of each host of the volume, one
 * request per host (gluster-block-apid asks the host for its LIO state).
 */
export async function loadPaths(volume) {
    const list = await api.hosts(volume);
    const hosts = await Promise.all(list.hosts.map(h =>
        api.host(volume, h.host).then(d => d, error => ({ ...h, error, block_states: [] }))));
    const paths = {};
    for (const h of hosts) {
        for (const b of h.block_states || []) {
            (paths[b.name] = paths[b.name] || {})[h.host] = { ...b, daemon: h.daemon, maintenance: h.maintenance };
        }
    }
    return { paths, hosts, t: Date.now() };
}

/* sums of the counters of the paths in @paths (object or list), null when none told */
export function totals(paths) {
    const reported = Object.values(paths || {}).filter(p => p.scsi_cmds !== null && p.scsi_cmds !== undefined);
    if (!reported.length)
        return null;
    const sum = key => reported.reduce((n, p) => n + (p[key] || 0), 0);
    const initiators = new Set(reported.flatMap(p => p.sessions || []));
    return { cmds: sum("scsi_cmds"), read: sum("read_mb"), write: sum("write_mb"), initiators: [...initiators] };
}

/*
 * The counters are whole MB: over a short interval (a poll right after a
 * tab switch) they give rates far off. Samples closer than this to the
 * previous one are left out.
 */
const MIN_GAP_MS = 4000;

function record(list, t, sums) {
    if (!sums)
        return;
    if (!list.length || t - list[list.length - 1].t >= MIN_GAP_MS)
        list.push({ t, cmds: sums.cmds, read: sums.read, write: sums.write });
    if (list.length > SAMPLES_KEPT)
        list.splice(0, list.length - SAMPLES_KEPT);
}

/*
 * Poll the counters of @volume (every 10 s, every 5 s with @fast) and keep
 * their samples. Returns the last answer and the samples of the blocks, of
 * the hosts and of each path (block on a host).
 */
export function useIoHistory(volume, fast) {
    const poll = usePoll(() => loadPaths(volume), [volume], fast ? POLL_FAST_MS : undefined);
    const history = useMemo(() => (HISTORY[volume] = HISTORY[volume] || { blocks: {}, hosts: {}, paths: {} }),
                            [volume]);
    const [, setSampled] = useState(0);
    const data = poll.data;

    useEffect(() => {
        if (!data)
            return;
        for (const [name, p] of Object.entries(data.paths))
            record(history.blocks[name] = history.blocks[name] || [], data.t, totals(p));
        for (const h of data.hosts) {
            record(history.hosts[h.host] = history.hosts[h.host] || [], data.t, totals(h.block_states));
            const mine = history.paths[h.host] = history.paths[h.host] || {};
            for (const b of h.block_states || [])
                record(mine[b.name] = mine[b.name] || [], data.t, totals([b]));
        }
        setSampled(n => n + 1);
    }, [data, history]);

    return { ...poll, history };
}
