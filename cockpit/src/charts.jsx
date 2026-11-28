/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * Small I/O charts of the counters of LIO (read and written since the
 * target was set up), no history. Two series, read and written, in fixed
 * order: blue and orange, validated for colour blindness in light and dark
 * mode (app.css). Bars grow from one baseline on the left, 4px rounded at
 * the data end; a legend names the series, the exact values are in the
 * tooltips, in the labels of the path chart and in the table of paths.
 */

/* global cockpit */

import React from "react";
import { Tooltip } from "@patternfly/react-core";

import { _, format, formatBytes } from "./util.js";

const MB = 1024 * 1024;

export function IoLegend({ cmds }) {
    return (
        <span className="gb-io gb-io-legend">
            {cmds && <span><i className="gb-swatch gb-cmds" />{_("Commands")}</span>}
            <span><i className="gb-swatch gb-read" />{_("Read")}</span>
            <span><i className="gb-swatch gb-write" />{_("Written")}</span>
        </span>
    );
}

/* "22:04:05" in the language of Cockpit, not of the browser */
function clock(ms) {
    return new Date(ms).toLocaleTimeString(cockpit.language || undefined,
                                           { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/*
 * Throughput of a block over time, since the page was opened: rates from the
 * differences of the counters of successive samples (@samples: {t ms, read
 * MB, write MB}, the sums of all paths). Lines of 2px over a light wash of
 * their colour, one Y axis in MB/s, a crosshair with the values on hover.
 */
/* width of the I/O charts of a block: all of them line up */
export const CHART_W = 640;

/*
 * MB/s and commands/s between successive samples; a counter that went back
 * (target set up again) is skipped
 */
export function rates(samples) {
    const pts = [];
    for (let i = 1; i < (samples || []).length; i++) {
        const a = samples[i - 1], b = samples[i];
        const dt = (b.t - a.t) / 1000;
        if (dt <= 0 || b.read < a.read || b.write < a.write || b.cmds < a.cmds)
            continue;
        pts.push({ t: b.t, read: (b.read - a.read) / dt, write: (b.write - a.write) / dt,
                   cmds: ((b.cmds || 0) - (a.cmds || 0)) / dt });
    }
    return pts;
}

/* 310 cmds/s, 2.5 cmds/s */
export function formatCmdRate(v) {
    return format(_("$0 cmds/s"), v >= 10 ? v.toFixed(0) : String(Number(v.toFixed(1))));
}

/* 48 MB/s, 2.5 MB/s, 0 MB/s */
export function formatRate(v) {
    return format(_("$0 MB/s"), v >= 10 ? v.toFixed(0) : String(Number(v.toFixed(1))));
}

/*
 * The throughput of a table row since the page was opened, in small: the
 * two lines without axes, on the scale of the row; the values of now in the
 * tooltip. With @cmds a third line, the commands per second, on a scale of
 * its own (another unit: no common axis); the tooltip has its value.
 */
export function Sparkline({ samples, cmds }) {
    const pts = rates(samples);
    if (pts.length < 2) {
        return (
            <Tooltip content={_("Collecting samples: the throughput shows after a few refreshes.")}>
                <span tabIndex={0} className="pf-v5-u-color-200">—</span>
            </Tooltip>
        );
    }
    const W = 140, H = 28, pad = 3;
    const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    const max = Math.max(0.1, ...pts.flatMap(p => [p.read, p.write]));
    const x = t => pad + ((W - 2 * pad) * (t - t0)) / (t1 - t0);
    const cmax = Math.max(0.1, ...pts.map(p => p.cmds));
    const y = (v, k) => H - pad - ((H - 2 * pad) * v) / (k === "cmds" ? cmax : max);
    const line = k => pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p[k], k).toFixed(1)}`).join(" ");
    const now = pts[pts.length - 1];
    const text = cmds
        ? format(_("now: $0, read $1, written $2"), formatCmdRate(now.cmds), formatRate(now.read), formatRate(now.write))
        : format(_("now: read $0, written $1"), formatRate(now.read), formatRate(now.write));
    return (
        <Tooltip content={text}>
            <svg className="gb-io gb-spark" width={W} height={H} viewBox={`0 0 ${W} ${H}`}
                 tabIndex={0} role="img" aria-label={text}>
                {!cmds && <path className="gb-area gb-area-read"
                                d={`${line("read")} L${x(t1)},${H - pad} L${x(t0)},${H - pad} Z`} />}
                {cmds && <path className="gb-line gb-line-cmds" d={line("cmds")} />}
                <path className="gb-line gb-line-read" d={line("read")} />
                <path className="gb-line gb-line-write" d={line("write")} />
                {cmds && <circle className="gb-dot gb-col-cmds" cx={x(now.t)} cy={y(now.cmds, "cmds")} r={2.5} />}
                <circle className="gb-dot gb-col-read" cx={x(now.t)} cy={y(now.read)} r={2.5} />
                <circle className="gb-dot gb-col-write" cx={x(now.t)} cy={y(now.write)} r={2.5} />
            </svg>
        </Tooltip>
    );
}

/*
 * @samples: cumulative MB, the rates are computed; or @points: values per
 * time already ({t ms, read, write}) with their @title and @fmt (value ->
 * text, also the axis), e.g. commands per second or latency.
 */
export function ThroughputChart({ samples, points, title = _("Throughput"), fmt = formatRate }) {
    const [hover, setHover] = React.useState(null);
    const W = CHART_W, H = 200, top = 12, bottom = 28, left = 64, right = 12;
    const plotW = W - left - right, plotH = H - top - bottom;
    const pts = (points || rates(samples)).filter(p => p.read !== null && p.write !== null);

    if (pts.length < 2) {
        return (
            <div className="gb-io gb-pathio">
                <div className="gb-pathio-head"><strong>{title}</strong><IoLegend /></div>
                <p className="pf-v5-u-color-200 pf-v5-u-font-size-sm">
                    {_("Collecting samples: the throughput shows after a few refreshes.")}
                </p>
            </div>
        );
    }

    const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    const max = Math.max(points ? 1e-9 : 0.1, ...pts.flatMap(p => [p.read, p.write]));
    const step = niceStep(max);
    const ticks = [];
    for (let v = 0; v <= max + step * 0.999; v += step)
        ticks.push(v);
    const yMax = ticks[ticks.length - 1];
    const x = t => left + (t1 > t0 ? (plotW * (t - t0)) / (t1 - t0) : plotW);
    const y = v => top + plotH - (plotH * v) / yMax;
    const line = k => pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
    const area = k => `${line(k)} L${x(t1).toFixed(1)},${y(0)} L${x(t0).toFixed(1)},${y(0)} Z`;
    const rate = fmt;

    const onMove = e => {
        const r = e.currentTarget.getBoundingClientRect();
        const px = ((e.clientX - r.left) / r.width) * W;
        let best = 0;
        for (let i = 1; i < pts.length; i++)
            if (Math.abs(x(pts[i].t) - px) < Math.abs(x(pts[best].t) - px))
                best = i;
        setHover(best);
    };
    const h = hover !== null ? pts[hover] : null;
    const xTicks = [t0, t0 + (t1 - t0) / 2, t1];

    return (
        <div className="gb-io gb-pathio" role="group" aria-label={title}>
            <div className="gb-pathio-head">
                <strong>{title}</strong>
                <IoLegend />
            </div>
            <svg className="gb-colchart" width={W} height={H} viewBox={`0 0 ${W} ${H}`}
                 role="img" onMouseMove={onMove} onMouseLeave={() => setHover(null)}
                 aria-label={format(_("now: read $0, written $1"), rate(pts[pts.length - 1].read),
                                    rate(pts[pts.length - 1].write))}>
                {ticks.map(v => (
                    <g key={v}>
                        <line className="gb-grid" x1={left} x2={W - right} y1={y(v)} y2={y(v)} />
                        <text className="gb-axis" x={left - 8} y={y(v)} dy="0.32em" textAnchor="end">{rate(v)}</text>
                    </g>
                ))}
                {xTicks.map((t, i) => (
                    <text key={i} className="gb-axis" x={x(t)} y={H - 8}
                          textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}>{clock(t)}</text>
                ))}
                <path className="gb-area gb-area-read" d={area("read")} />
                <path className="gb-area gb-area-write" d={area("write")} />
                <path className="gb-line gb-line-read" d={line("read")} />
                <path className="gb-line gb-line-write" d={line("write")} />
                <line className="gb-baseline" x1={left} x2={W - right} y1={y(0)} y2={y(0)} />
                {h && (
                    <g pointerEvents="none">
                        <line className="gb-crosshair" x1={x(h.t)} x2={x(h.t)} y1={top} y2={y(0)} />
                        <circle className="gb-dot gb-col-read" cx={x(h.t)} cy={y(h.read)} r={4} />
                        <circle className="gb-dot gb-col-write" cx={x(h.t)} cy={y(h.write)} r={4} />
                        <g transform={`translate(${Math.min(x(h.t) + 10, W - right - 150)},${top + 4})`}>
                            <rect className="gb-tip" width={148} height={54} rx={4} />
                            <text className="gb-tip-text" x={8} y={16}>{clock(h.t)}</text>
                            <text className="gb-tip-text" x={8} y={32}>{format(_("read $0"), rate(h.read))}</text>
                            <text className="gb-tip-text" x={8} y={47}>{format(_("written $0"), rate(h.write))}</text>
                        </g>
                    </g>
                )}
            </svg>
        </div>
    );
}

/* a round step for about @n ticks up to @max: 1, 2, 2.5 or 5 times 10^k */
function niceStep(max, n = 4) {
    const raw = max / n;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / p;
    return p * (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10);
}

/*
 * The paths of one block as a column chart: per host two columns, read and
 * written, from one baseline; a Y axis in bytes with round ticks and
 * hairline grid, values above the columns, the prio path named under its
 * host. The table of paths below is its table view.
 */
export function PathIoChart({ rows }) {
    /* as wide as the throughput chart above it, the hosts share the width */
    const H = 180, top = 22, bottom = 40, left = 64, right = 12;
    const BAR = 22, GAP = 2;
    const width = CHART_W;
    const SLOT = (width - left - right) / Math.max(1, rows.length);
    const plotH = H - top - bottom;

    /* the axis in the unit of the largest value */
    const maxBytes = Math.max(MB, ...rows.flatMap(r => [r.read * MB, r.write * MB]));
    const units = [["B", 1], ["KiB", 1024], ["MiB", MB], ["GiB", 1024 * MB], ["TiB", 1024 * 1024 * MB]];
    const [unit, div] = units.filter(([, d]) => maxBytes >= d).pop();
    const step = niceStep(maxBytes / div);
    const ticks = [];
    for (let t = 0; t <= maxBytes / div + step * 0.999; t += step)
        ticks.push(t);
    const top_ = ticks[ticks.length - 1] * div;
    const y = bytes => top + plotH - (plotH * bytes) / top_;

    return (
        <div className="gb-io gb-pathio" role="group" aria-label={_("I/O per path")}>
            <div className="gb-pathio-head">
                <strong>{_("I/O per path")}</strong>
                <IoLegend />
            </div>
            <svg className="gb-colchart" width={width} height={H} viewBox={`0 0 ${width} ${H}`}
                 role="img" aria-label={rows.map(r => r.known
                     ? `${r.host}: ${format(_("read $0, written $1"), formatBytes(r.read * MB), formatBytes(r.write * MB))}`
                     : `${r.host}: ${_("the host does not answer")}`).join("; ")}>
                {ticks.map(t => (
                    <g key={t}>
                        <line className="gb-grid" x1={left} x2={width - right} y1={y(t * div)} y2={y(t * div)} />
                        <text className="gb-axis" x={left - 8} y={y(t * div)} dy="0.32em" textAnchor="end">
                            {`${Number(t.toFixed(2))} ${unit}`}
                        </text>
                    </g>
                ))}
                {rows.map((r, i) => {
                    const cx = left + SLOT * i + SLOT / 2;
                    const bars = [["read", r.read, _("read $0")], ["write", r.write, _("written $0")]];
                    return (
                        <g key={r.host}>
                            {r.known
                                ? bars.map(([k, v, label], j) => {
                                    const bytes = v * MB;
                                    const x = cx - BAR - GAP / 2 + j * (BAR + GAP);
                                    const h = Math.max(0, y(0) - y(bytes));
                                    const rr = Math.min(4, h);
                                    /* square at the baseline, 4px round at the top; nothing for zero */
                                    const d = h > 0
                                        ? `M${x},${y(0)} V${y(bytes) + rr} Q${x},${y(bytes)} ${x + rr},${y(bytes)} ` +
                                          `H${x + BAR - rr} Q${x + BAR},${y(bytes)} ${x + BAR},${y(bytes) + rr} V${y(0)} Z`
                                        : "";
                                    return (
                                        <g key={k}>
                                            <title>{`${r.host}: ${format(label, formatBytes(bytes))}`}</title>
                                            {d && <path className={`gb-col gb-col-${k}`} d={d} />}
                                            {/* labels of the pair point outwards, they never meet */}
                                            <text className="gb-value" y={y(bytes) - 5}
                                                  x={j === 0 ? x + BAR - 1 : x + 1}
                                                  textAnchor={j === 0 ? "end" : "start"}>
                                                {formatBytes(bytes)}
                                            </text>
                                        </g>
                                    );
                                })
                                : <text className="gb-axis" x={cx} y={y(0) - 8} textAnchor="middle">
                                    {_("the host does not answer")}
                                </text>}
                            <text className="gb-host" x={cx} y={y(0) + 16} textAnchor="middle">{r.host}</text>
                            {r.prio && <text className="gb-axis" x={cx} y={y(0) + 30} textAnchor="middle">{_("prio")}</text>}
                        </g>
                    );
                })}
                <line className="gb-baseline" x1={left} x2={width - right} y1={y(0)} y2={y(0)} />
            </svg>
        </div>
    );
}
