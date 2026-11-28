/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * The metrics of one host of the volume, as gluster-blockd of that host
 * reads its files (tcmu-runner, gluster-blockd, LIO): per block the I/O and
 * the latency tcmu-runner sees, its lock and errors; gluster-blockd itself.
 * Rates come from the writes of the tcmu-runner file since the page was
 * opened (prom.js), the long history is in Prometheus/Grafana.
 */

import React, { useEffect, useMemo, useState } from "react";
import {
    Alert, Card, CardBody, CardHeader, CardTitle, DescriptionList, DescriptionListDescription,
    DescriptionListGroup, DescriptionListTerm, EmptyState, EmptyStateHeader, FormSelect, FormSelectOption,
    Label,
} from "@patternfly/react-core";
import { Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";

import { api } from "./api.js";
import { ThroughputChart, formatRate } from "./charts.jsx";
import { ErrorState, Loading, StaleAlert } from "./common.jsx";
import { usePoll } from "./hooks.js";
import { between, interval, snapshot } from "./prom.js";
import { _, format, formatBytes } from "./util.js";

const POLL_MS = 5000;
const KEPT = 90;
const MIB = 1024 * 1024;

/* volume -> host -> [snapshot], one per write of the tcmu-runner file */
const HISTORY = {};

function useHostMetrics(volume, host) {
    const poll = usePoll(() => (host ? api.hostMetrics(volume, host) : Promise.resolve(null)),
                         [volume, host], POLL_MS);
    const [, setN] = useState(0);
    const list = useMemo(() => {
        HISTORY[volume] = HISTORY[volume] || {};
        return (HISTORY[volume][host] = HISTORY[volume][host] || []);
    }, [volume, host]);

    /* usePoll keeps the last answer while it reloads: that of the host before */
    const data = poll.data && poll.data.host === host ? poll.data : null;

    useEffect(() => {
        if (!data)
            return;
        const s = snapshot(data);
        const last = list[list.length - 1];
        if (s.t !== null && (!last || last.t !== s.t)) {
            list.push(s);
            if (list.length > KEPT)
                list.splice(0, list.length - KEPT);
            setN(n => n + 1);
        }
    }, [data, list]);

    return { ...poll, data, loading: poll.loading || (Boolean(poll.data) && !data), history: list };
}

/* 0.42 ms, 12 ms, 1.2 s */
export function formatLatency(sec) {
    if (sec === null || sec === undefined)
        return "—";
    if (sec < 0.001)
        return format(_("$0 ms"), (sec * 1000).toFixed(2));
    if (sec < 1)
        return format(_("$0 ms"), (sec * 1000).toFixed(sec < 0.01 ? 1 : 0));
    return format(_("$0 s"), sec.toFixed(1));
}

function formatIops(v) {
    if (v === null || v === undefined)
        return "—";
    return format(_("$0 IOPS"), v >= 10 ? v.toFixed(0) : String(Number(v.toFixed(1))));
}

const num = v => (v === null || v === undefined ? "—" : v.toLocaleString());

const SOURCE_NAMES = {
    "tcmu-runner": "tcmu-runner",
    "gluster-blockd": "gluster-blockd",
    lio: "LIO",
};

const SOURCE_STATES = {
    off: _("not configured"),
    absent: _("no file"),
    unreadable: _("unreadable"),
};

/* the files of the host and how old they are */
function Sources({ sources, stale }) {
    return (
        <span className="gb-sources">
            {sources.map(s => {
                const old = s.state === "ok" && s.age_sec !== null && s.age_sec > stale;
                const color = s.state !== "ok" ? (s.state === "off" ? "grey" : "orange") : old ? "orange" : "green";
                const text = s.state === "ok"
                    ? format(old ? _("$0: $1 s old") : _("$0: $1 s ago"), SOURCE_NAMES[s.name] || s.name, s.age_sec)
                    : `${SOURCE_NAMES[s.name] || s.name}: ${SOURCE_STATES[s.state] || s.state}`;
                return <Label key={s.name} isCompact color={color} className="pf-v5-u-mr-sm">{text}</Label>;
            })}
        </span>
    );
}

const LOCK_TEXT = {
    write_locked: _("serving I/O"),
    unlocked: _("standby"),
    read_locked: _("read locked"),
    read_locking: _("locking"),
    write_locking: _("locking"),
    unknown: _("unknown"),
};

function BlockState({ d }) {
    return (
        <>
            <Label isCompact color={d.lock === "write_locked" ? "blue" : "grey"}>
                {LOCK_TEXT[d.lock] || d.lock || "—"}
            </Label>
            {d.recovery === 1 && <Label isCompact color="orange" className="pf-v5-u-ml-xs">{_("in recovery")}</Label>}
        </>
    );
}

/* what went wrong for a block since tcmu-runner started */
function BlockErrors({ d }) {
    const item = (term, value) => (
        <DescriptionListGroup>
            <DescriptionListTerm>{term}</DescriptionListTerm>
            <DescriptionListDescription>{value}</DescriptionListDescription>
        </DescriptionListGroup>
    );
    const statuses = Object.entries(d.statuses).filter(([, n]) => n > 0);
    const glfs = d.glfsErrors.filter(e => e.value > 0);
    return (
        <DescriptionList isCompact isHorizontal horizontalTermWidthModifier={{ default: "24ch" }}>
            {item(_("Commands not completed ok"),
                  statuses.length ? statuses.map(([st, n]) => `${st}: ${num(n)}`).join(", ") : _("none"))}
            {item(_("Gluster errors"),
                  glfs.length ? glfs.map(e => `${e.op} ${e.errno}: ${num(e.value)}`).join(", ") : _("none"))}
            {item(_("Commands timed out"), num(d.timedOut))}
            {item(_("Connections lost"), num(d.connLost))}
            {item(_("Lock lost"), num(d.lockLost))}
            {d.size !== null && item(_("Size"), formatBytes(d.size))}
        </DescriptionList>
    );
}

export function MetricsTab({ volume }) {
    const { data: hostData, error: hostError, loading: hostLoading } = usePoll(() => api.hosts(volume), [volume]);
    const [host, setHost] = useState(null);
    const [block, setBlock] = useState(null);

    const hosts = useMemo(() => hostData?.hosts || [], [hostData]);
    useEffect(() => {
        if (!host && hosts.length)
            setHost((hosts.find(h => h.daemon === "up") || hosts[0]).host);
    }, [host, hosts]);

    const { data, error, loading, history } = useHostMetrics(volume, host);

    if (!hostData && hostLoading)
        return <Loading />;
    if (!hostData)
        return <ErrorState error={hostError} />;
    if (!hosts.length)
        return <EmptyState><EmptyStateHeader titleText={_("No hosts")} headingLevel="h3" /></EmptyState>;

    const last = history[history.length - 1] || (data ? snapshot(data) : null);
    const prev = history.length > 1 ? history[history.length - 2] : null;
    const every = interval(history);
    /* a file older than three of its intervals: the writer hangs */
    const stale = 3 * (every || 15) + 5;
    const tcmu = data?.sources?.find(s => s.name === "tcmu-runner");
    const names = last ? Object.keys(last.devices) : [];
    const selected = block && names.includes(block) ? block : names[0];
    const points = (f) => history.slice(1).map((s, i) => {
        const r = between(s, history[i], selected);
        return { t: s.t * 1000, ...f(r) };
    });

    return (
        <>
            <StaleAlert error={data ? error : null} />
            <div className="pf-v5-u-display-flex pf-v5-u-align-items-center pf-v5-u-flex-wrap pf-v5-u-mb-md gb-metrics-bar">
                <FormSelect value={host || ""} aria-label={_("Host")} className="gb-host-select"
                            onChange={(e, v) => { setHost(v); setBlock(null) }}>
                    {hosts.map(h => <FormSelectOption key={h.host} value={h.host} label={h.host} />)}
                </FormSelect>
                {data?.daemon === "up" && <Sources sources={data.sources} stale={stale} />}
                {last?.version &&
                    <span className="pf-v5-u-color-200 pf-v5-u-font-size-sm">
                        {format(_("tcmu-runner $0"), last.version)}
                        {every && ` · ${format(_("written every $0 s"), every)}`}
                    </span>}
            </div>

            {!data && loading && <Loading />}
            {!data && !loading && error && <ErrorState error={error} />}
            {data?.daemon === "old-version" &&
                <Alert isInline variant="info" title={format(_("gluster-blockd on $0 is too old for metrics"), host)}>
                    {_("It reports them from version 0.5.34 on.")}
                </Alert>}
            {data && data.daemon !== "up" && data.daemon !== "old-version" &&
                <Alert isInline variant="danger" title={format(_("$0 does not answer"), host)}>{data.error}</Alert>}
            {data?.daemon === "up" && tcmu?.state === "off" &&
                <Alert isInline variant="warning" className="pf-v5-u-mb-md"
                       title={_("tcmu-runner writes no metrics on this host")}>
                    {_("Set metrics_file in /etc/tcmu/tcmu.conf and restart tcmu-runner.")}
                </Alert>}
            {data?.daemon === "up" && tcmu && ["absent", "unreadable"].includes(tcmu.state) &&
                <Alert isInline variant="warning" className="pf-v5-u-mb-md"
                       title={format(_("The metrics file of tcmu-runner is missing: $0"), tcmu.path)}>
                    {_("Is tcmu-runner running with metrics_file set?")}
                </Alert>}

            {data?.daemon === "up" && names.length > 0 &&
                <>
                    <Table aria-label={_("Block devices")} variant="compact" className="pf-v5-u-mb-lg">
                        <Thead>
                            <Tr>
                                <Th modifier="wrap">{_("Block")}</Th>
                                <Th modifier="wrap">{_("IOPS read / write")}</Th>
                                <Th modifier="wrap">{_("Read")}</Th>
                                <Th modifier="wrap">{_("Written")}</Th>
                                <Th modifier="wrap">{_("Latency p99 read / write")}</Th>
                                <Th modifier="wrap">{_("In flight")}</Th>
                                <Th modifier="wrap">{_("I/O errors")}</Th>
                                <Th modifier="wrap">{_("State")}</Th>
                            </Tr>
                        </Thead>
                        <Tbody>
                            {names.map(name => {
                                const d = last.devices[name];
                                const r = between(last, prev, name);
                                return (
                                    <Tr key={name} isClickable isRowSelected={name === selected}
                                        onRowClick={() => setBlock(name)}>
                                        <Td dataLabel={_("Block")}>{name}</Td>
                                        <Td dataLabel={_("IOPS read / write")}>
                                            {r.readIops === null ? "—" : `${formatIops(r.readIops)} / ${formatIops(r.writeIops)}`}
                                        </Td>
                                        <Td dataLabel={_("Read")}>{r.readBps === null ? "—" : formatRate(r.readBps / MIB)}</Td>
                                        <Td dataLabel={_("Written")}>{r.writeBps === null ? "—" : formatRate(r.writeBps / MIB)}</Td>
                                        <Td dataLabel={_("Latency p99 read / write")}>
                                            {`${formatLatency(r.latency.read.p99)} / ${formatLatency(r.latency.write.p99)}`}
                                        </Td>
                                        <Td dataLabel={_("In flight")}>{num(d.inflight)}</Td>
                                        <Td dataLabel={_("I/O errors")}>
                                            {d.ioErrors > 0
                                                ? <Label isCompact color="red">{num(d.ioErrors)}</Label>
                                                : num(d.ioErrors)}
                                        </Td>
                                        <Td dataLabel={_("State")}><BlockState d={d} /></Td>
                                    </Tr>
                                );
                            })}
                        </Tbody>
                    </Table>
                    <p className="pf-v5-u-mb-md pf-v5-u-color-200 pf-v5-u-font-size-sm">
                        {_("Rates between the last two writes of the tcmu-runner file, latency inside tcmu-runner (backend and queueing, not the network); I/O errors since tcmu-runner started. Click a block for its charts.")}
                    </p>

                    {selected &&
                        <Card isCompact className="pf-v5-u-mb-md">
                            <CardHeader><CardTitle component="h3">{selected}</CardTitle></CardHeader>
                            <CardBody>
                                <ThroughputChart points={points(r => ({ read: r.readBps === null ? null : r.readBps / MIB,
                                                                       write: r.writeBps === null ? null : r.writeBps / MIB }))} />
                                <ThroughputChart title={_("Commands")} fmt={formatIops}
                                                 points={points(r => ({ read: r.readIops, write: r.writeIops }))} />
                                <ThroughputChart title={_("Latency p99")} fmt={formatLatency}
                                                 points={points(r => ({ read: r.latency.read.p99, write: r.latency.write.p99 }))} />
                                <BlockErrors d={last.devices[selected]} />
                            </CardBody>
                        </Card>}
                </>}
            {data?.daemon === "up" && tcmu?.state === "ok" && !names.length &&
                <EmptyState><EmptyStateHeader titleText={_("tcmu-runner reports no block of this volume")} headingLevel="h3" /></EmptyState>}

            {data?.daemon === "up" && last?.blockd.version &&
                <Card isCompact>
                    <CardHeader><CardTitle component="h3">{format(_("gluster-blockd $0"), last.blockd.version)}</CardTitle></CardHeader>
                    <CardBody>
                        <DescriptionList isCompact isHorizontal horizontalTermWidthModifier={{ default: "24ch" }}>
                            <DescriptionListGroup>
                                <DescriptionListTerm>{_("Requests failed")}</DescriptionListTerm>
                                <DescriptionListDescription>
                                    {format(_("$0 of $1"), num(last.blockd.requestsFailed ?? 0), num(last.blockd.requests ?? 0))}
                                </DescriptionListDescription>
                            </DescriptionListGroup>
                            <DescriptionListGroup>
                                <DescriptionListTerm>{_("Operations running")}</DescriptionListTerm>
                                <DescriptionListDescription>{num(last.blockd.running ?? 0)}</DescriptionListDescription>
                            </DescriptionListGroup>
                            <DescriptionListGroup>
                                <DescriptionListTerm>{_("targetcli failures")}</DescriptionListTerm>
                                <DescriptionListDescription>{num(last.blockd.targetcliFailed ?? 0)}</DescriptionListDescription>
                            </DescriptionListGroup>
                            <DescriptionListGroup>
                                <DescriptionListTerm>{_("Services")}</DescriptionListTerm>
                                <DescriptionListDescription>
                                    {last.blockd.services.map(s => (
                                        <Label key={s.service} isCompact color={s.up ? "green" : "red"} className="pf-v5-u-mr-xs">
                                            {s.service}
                                        </Label>
                                    ))}
                                </DescriptionListDescription>
                            </DescriptionListGroup>
                        </DescriptionList>
                    </CardBody>
                </Card>}
        </>
    );
}
