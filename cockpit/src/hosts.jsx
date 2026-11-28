/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * The hosts that export the blocks of a volume, and the paths of the blocks
 * on each host (ALUA group: ao = prio path, ano).
 */

import React, { useState } from "react";
import { Alert, Button, EmptyState, EmptyStateHeader, Label } from "@patternfly/react-core";
import { ExchangeAltIcon } from "@patternfly/react-icons";
import { ActionsColumn, ExpandableRowContent, Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";

import { api } from "./api.js";
import { IoLegend, Sparkline } from "./charts.jsx";
import { ErrorState, Loading, StaleAlert, StateLabel } from "./common.jsx";
import { MaintenanceDialog } from "./hostdialogs.jsx";
import { usePoll, useStoredToggle } from "./hooks.js";
import { useIoHistory } from "./iohistory.js";
import { BusyNote, useVolumeOps } from "./operations.jsx";
import { _, format, hasFeature } from "./util.js";

const MAINTENANCE = {
    active: _("active"),
    entering: _("entering maintenance"),
    maintenance: _("in maintenance"),
    leaving: _("leaving maintenance"),
};

/* tcmu-runner as gluster-blockd sees it */
const SERVICE = {
    running: _("up"),
    stopped: _("down"),
};

const DAEMON = {
    up: _("up"),
    unreachable: _("unreachable"),
    "old-version": _("old version"),
    error: _("error"),
    unknown: _("unknown"),
};

const PATH_IO_FORMAT_KEY = "gluster-block:path-io-format";

/*
 * The blocks of the volume on one host, read when its row is opened. The I/O
 * of each path: a small chart of commands, read and written per second
 * (@samples: the samples of the paths of this host), or the counters.
 */
function HostBlocks({ volume, host, samples }) {
    const { data, error, loading } = usePoll(() => api.host(volume, host), [volume, host]);
    const [ioFmt, toggleIoFmt] = useStoredToggle(PATH_IO_FORMAT_KEY, ["chart", "text"]);

    if (!data && loading)
        return <Loading />;
    if (!data)
        return <Alert isInline variant="danger" title={error?.message || String(error)} />;

    return (
        <>
            {ioFmt === "chart" &&
                <div className="pf-v5-u-display-flex pf-v5-u-justify-content-flex-end">
                    <IoLegend cmds />
                </div>}
            <Table aria-label={format(_("Paths on $0"), host)} variant="compact" borders={false}>
                <Thead>
                    <Tr>
                        <Th>{_("Block")}</Th>
                        <Th>{_("Path")}</Th>
                        <Th>{_("TPG")}</Th>
                        <Th>{_("Backstore")}</Th>
                        <Th>{_("Initiators")}</Th>
                        <Th modifier="nowrap">
                            <Button variant="plain" className="pf-v5-u-p-0 gb-th-toggle" onClick={toggleIoFmt}
                                    icon={<ExchangeAltIcon />} iconPosition="end"
                                    aria-label={ioFmt === "chart" ? _("I/O, show as numbers") : _("I/O, show as charts")}>
                                {_("I/O")}
                            </Button>
                        </Th>
                        <Th modifier="wrap">{_("Problem")}</Th>
                    </Tr>
                </Thead>
                <Tbody>
                    {data.block_states.map(b => (
                        <Tr key={b.name}>
                            <Td dataLabel={_("Block")}>{b.name}</Td>
                            <Td dataLabel={_("Path")}>
                                {b.alua === "ao" && <Label isCompact color="blue">{_("prio (active/optimized)")}</Label>}
                                {b.alua === "ano" && <Label isCompact>{_("active/non-optimized")}</Label>}
                                {!b.alua && "—"}
                            </Td>
                            <Td dataLabel={_("TPG")}>
                                {b.tpg ? format(b.tpg_enabled ? _("$0 enabled") : _("$0 disabled"), b.tpg) : "—"}
                            </Td>
                            <Td dataLabel={_("Backstore")}>
                                {b.backstore_loaded === null ? "—" : b.backstore_loaded ? _("loaded") : _("not loaded")}
                            </Td>
                            <Td dataLabel={_("Initiators")} className="gb-mono">
                                {b.sessions.length ? b.sessions.map(s => <div key={s}>{s}</div>) : "—"}
                            </Td>
                            <Td dataLabel={_("I/O")}>
                                {b.scsi_cmds === null ? "—"
                                    : ioFmt === "chart" ? <Sparkline samples={samples?.[b.name]} cmds />
                                        : format(_("$0 cmds, $1 MB read, $2 MB written"),
                                                 b.scsi_cmds, b.read_mb, b.write_mb)}
                            </Td>
                            <Td dataLabel={_("Problem")}>{b.problem || "—"}</Td>
                        </Tr>
                    ))}
                </Tbody>
            </Table>
        </>
    );
}

/*
 * @version: /version of the volume, what all its hosts support; the
 * actions they do not support are not offered.
 */
export function HostsTab({ volume, version }) {
    const { data, error, loading, reload } = usePoll(() => api.hosts(volume), [volume]);
    const { busyText, reload: reloadOps } = useVolumeOps(volume);
    const [expanded, setExpanded] = useState({});
    const [dialog, setDialog] = useState(null);
    /* the throughput of each host (the sums of its paths), more often while a host is open */
    const { history } = useIoHistory(volume, Object.values(expanded).some(Boolean));

    const can = { maintenance: hasFeature(version, "host_maintenance") };
    const changed = () => {
        reload();
        reloadOps();
    };
    const close = () => {
        setDialog(null);
        changed();
    };

    if (!data && loading)
        return <Loading />;
    if (!data)
        return <ErrorState error={error} />;
    if (!data.hosts.length)
        return <EmptyState><EmptyStateHeader titleText={_("No hosts")} headingLevel="h3" /></EmptyState>;

    const cols = [_("Host"), _("gluster-blockd"), _("tcmu-runner"), _("Maintenance"),
                  _("Blocks"), _("Prio paths"), _("I/O"), _("Problems")];
    const busyTip = busyText ? { tooltipProps: { content: busyText }, isAriaDisabled: true } : {};
    const actions = h => {
        if (!can.maintenance)
            return [];
        const start = { title: _("Start maintenance"), onClick: () => setDialog({ kind: "start", host: h }), ...busyTip };
        const stop = { title: _("Stop maintenance"), onClick: () => setDialog({ kind: "stop", host: h }), ...busyTip };
        /* entering: the start may be run again, or given up */
        return h.maintenance === "active" ? [start]
            : h.maintenance === "entering" ? [start, stop]
                : h.maintenance === "maintenance" ? [stop] : [];
    };
    return (
        <>
            <StaleAlert error={error} />
            {!data.healthy &&
                <Alert isInline variant="warning" className="pf-v5-u-mb-md"
                       title={_("Some hosts or paths of this volume have problems")} />}
            <div className="pf-v5-u-display-flex pf-v5-u-justify-content-space-between pf-v5-u-align-items-center pf-v5-u-mb-sm">
                <div className="pf-v5-u-display-flex pf-v5-u-align-items-center">
                    <BusyNote volume={volume} text={busyText} />
                </div>
                <IoLegend />
            </div>
            {(dialog?.kind === "start" || dialog?.kind === "stop") &&
                <MaintenanceDialog volume={volume} host={dialog.host} action={dialog.kind}
                                   onClose={close} onStarted={changed} />}
            <Table aria-label={_("Hosts")} variant="compact">
                <Thead>
                    <Tr>
                        <Th screenReaderText={_("Paths")} />
                        {cols.map(c => <Th key={c} modifier="wrap">{c}</Th>)}
                        <Th screenReaderText={_("Actions")} />
                    </Tr>
                </Thead>
                {data.hosts.map((h, i) => {
                    const open = Boolean(expanded[h.host]);
                    return (
                        <Tbody key={h.host} isExpanded={open}>
                            <Tr>
                                <Td expand={{ rowIndex: i, isExpanded: open,
                                              onToggle: () => setExpanded(e => ({ ...e, [h.host]: !open })) }} />
                                <Td dataLabel={cols[0]}>{h.host}</Td>
                                <Td dataLabel={cols[1]}>
                                    <StateLabel state={h.daemon} text={DAEMON[h.daemon]} />
                                    {h.version && <span className="pf-v5-u-ml-sm gb-mono">{h.version}</span>}
                                </Td>
                                <Td dataLabel={cols[2]}>
                                    {/* a running service is "up", not a running operation */}
                                    <StateLabel state={h.tcmu_runner === "running" ? "up" : h.tcmu_runner}
                                                text={SERVICE[h.tcmu_runner]} />
                                </Td>
                                <Td dataLabel={cols[3]}>
                                    <StateLabel state={h.maintenance} text={MAINTENANCE[h.maintenance]} />
                                </Td>
                                <Td dataLabel={cols[4]}>
                                    {h.loaded === null ? h.blocks
                                        : format(_("$0 exported, $1 loaded, $2 enabled"), h.blocks, h.loaded, h.tpg_enabled)}
                                </Td>
                                <Td dataLabel={cols[5]}>{h.prio_paths}</Td>
                                <Td dataLabel={cols[6]}><Sparkline samples={history.hosts[h.host]} /></Td>
                                <Td dataLabel={cols[7]}>
                                    {h.problems.length
                                        ? <ul className="gb-problems">{h.problems.map(p => <li key={p}>{p}</li>)}</ul>
                                        : "—"}
                                </Td>
                                <Td isActionCell>
                                    {actions(h).length > 0 && <ActionsColumn items={actions(h)} />}
                                </Td>
                            </Tr>
                            <Tr isExpanded={open}>
                                <Td colSpan={10}>
                                    <ExpandableRowContent>
                                        {open && <HostBlocks volume={volume} host={h.host}
                                                             samples={history.paths[h.host]} />}
                                    </ExpandableRowContent>
                                </Td>
                            </Tr>
                        </Tbody>
                    );
                })}
            </Table>
        </>
    );
}
