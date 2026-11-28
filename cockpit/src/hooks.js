/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 */

/* global cockpit */

import { useCallback, useEffect, useRef, useState } from "react";

export const REFRESH_MS = 10000;

/*
 * A display format that a column header switches between @values[0] (the
 * default) and @values[1], remembered in the browser under @key.
 */
export function useStoredToggle(key, values) {
    const [value, setValue] = useState(() => {
        try {
            return localStorage.getItem(key) === values[1] ? values[1] : values[0];
        } catch (e) {
            return values[0];
        }
    });
    const toggle = () => setValue(v => {
        const next = v === values[0] ? values[1] : values[0];
        try {
            localStorage.setItem(key, next);
        } catch (e) {
            /* not remembered */
        }
        return next;
    });
    return [value, toggle];
}

/*
 * Call @fn now and every @interval ms while the page is visible; @deps
 * restart it. Keeps the last data while it reloads and after an error.
 */
export function usePoll(fn, deps, interval = REFRESH_MS) {
    const [state, setState] = useState({ data: null, error: null, loading: true });
    const gen = useRef(0);

    const load = useCallback(() => {
        const g = ++gen.current;
        return fn().then(data => {
            if (g === gen.current)
                setState({ data, error: null, loading: false });
        }, error => {
            if (g === gen.current)
                setState(s => ({ data: s.data, error, loading: false }));
        });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, deps);

    useEffect(() => {
        let timer = null;
        const schedule = () => {
            clearTimeout(timer);
            if (interval && !document.hidden)
                timer = setTimeout(() => load().finally(schedule), interval);
        };
        const onVisible = () => {
            if (!document.hidden)
                load().finally(schedule);
        };
        const counter = gen;     /* the ref object, not its value */
        setState(s => ({ ...s, loading: true }));
        load().finally(schedule);
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            counter.current++;
            clearTimeout(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [load, interval]);

    return { ...state, reload: load };
}

/* cockpit.location as React state: { path: [...], options: {...} } */
export function useLocation() {
    const [loc, setLoc] = useState({ path: cockpit.location.path, options: cockpit.location.options });

    useEffect(() => {
        const changed = () => setLoc({ path: cockpit.location.path, options: cockpit.location.options });
        cockpit.addEventListener("locationchanged", changed);
        return () => cockpit.removeEventListener("locationchanged", changed);
    }, []);

    return loc;
}
