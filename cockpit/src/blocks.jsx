/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * The block devices of a block hosting volume, with their paths: every host
 * of a block is a path, the prio path is the active/optimized one. The I/O
 * charts come from the counters of LIO on each host, sampled since the page
 * was opened (iohistory.js).
 */

/* global cockpit */

import React, { useState } from "react";
import {
    Alert, Button, DescriptionList, DescriptionListDescription, DescriptionListGroup, DescriptionListTerm,
    EmptyState, EmptyStateFooter, EmptyStateHeader, Label, Tooltip,
} from "@patternfly/react-core";
import { ActionsColumn, ExpandableRowContent, Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";

import { api } from "./api.js";
import { IoLegend, PathIoChart, Sparkline, ThroughputChart } from "./charts.jsx";
import { ErrorState, Loading, StaleAlert, StateLabel } from "./common.jsx";
import { CreateDialog, DeleteDialog, ResizeDialog } from "./dialogs.jsx";
import { usePoll } from "./hooks.js";
import { totals, useIoHistory } from "./iohistory.js";
import { operationText } from "./operations.jsx";
import { _, format, formatBytes, hasFeature } from "./util.js";

const CREATE_STATES = {
    in_progress: _("creating"),
    failed: _("create failed"),
};

const MB = 1024 * 1024;

/* "192.168.10.11, 192.168.10.12": all hosts of the block, the prio path in bold */
function PathList({ b }) {
    return b.hosts.map((h, i) => (
        <React.Fragment key={h.host}>
            {i > 0 && ", "}
            {h.host === b.prio_path
                ? <Tooltip content={_("prio path (active/optimized)")}><b>{h.host}</b></Tooltip>
                : <span className={h.exported ? "" : "pf-v5-u-danger-color-100"}>{h.host}</span>}
        </React.Fragment>
    ));
}

function PathsTable({ b, paths }) {
    return (
        <Table aria-label={format(_("Paths of $0"), b.name)} variant="compact" borders={false}>
            <Thead>
                <Tr>
                    <Th>{_("Host")}</Th>
                    <Th>{_("Path")}</Th>
                    <Th>{_("TPG")}</Th>
                    <Th>{_("Initiators")}</Th>
                    <Th>{_("Commands")}</Th>
                    <Th>{_("Read")}</Th>
                    <Th>{_("Written")}</Th>
                </Tr>
            </Thead>
            <Tbody>
                {b.hosts.map(h => {
                    const p = paths?.[h.host];
                    const known = p && p.scsi_cmds !== null;
                    return (
                        <Tr key={h.host}>
                            <Td dataLabel={_("Host")}>{h.host}</Td>
                            <Td dataLabel={_("Path")}>
                                {p?.alua === "ao" && <Label isCompact color="blue">{_("active/optimized (prio)")}</Label>}
                                {p?.alua === "ano" && <Label isCompact>{_("active/non-optimized")}</Label>}
                                {!p?.alua && <StateLabel state={p?.daemon || "unknown"}
                                                         text={p?.daemon === "up" ? _("no path") : _("host does not answer")} />}
                                {!h.exported && <> <StateLabel state="failed" text={h.state} /></>}
                            </Td>
                            <Td dataLabel={_("TPG")}>
                                {p?.tpg ? format(p.tpg_enabled ? _("$0 enabled") : _("$0 disabled"), p.tpg) : "—"}
                            </Td>
                            <Td dataLabel={_("Initiators")} className="gb-mono">
                                {p?.sessions?.length ? p.sessions.map(s => <div key={s}>{s}</div>) : "—"}
                            </Td>
                            <Td dataLabel={_("Commands")}>{known ? p.scsi_cmds.toLocaleString() : "—"}</Td>
                            <Td dataLabel={_("Read")}>{known ? formatBytes(p.read_mb * MB) : "—"}</Td>
                            <Td dataLabel={_("Written")}>{known ? formatBytes(p.write_mb * MB) : "—"}</Td>
                        </Tr>
                    );
                })}
            </Tbody>
        </Table>
    );
}

function BlockDetails({ b, paths, samples }) {
    const item = (term, value) => (
        <DescriptionListGroup>
            <DescriptionListTerm>{term}</DescriptionListTerm>
            <DescriptionListDescription>{value}</DescriptionListDescription>
        </DescriptionListGroup>
    );
    const t = totals(paths);
    return (
        <>
            <DescriptionList isCompact isHorizontal className="pf-v5-u-mb-md"
                             horizontalTermWidthModifier={{ default: "20ch" }}>
                {item(_("Target IQN"), <span className="gb-mono">{b.iqn}</span>)}
                {item(_("Initiators"), t?.initiators.length
                    ? <span className="gb-mono">{t.initiators.map(s => <div key={s}>{s}</div>)}</span>
                    : _("none logged in"))}
                {item(_("Portals"), b.portals.join(", ") || "—")}
            </DescriptionList>
            <ThroughputChart samples={samples || []} />
            <PathIoChart rows={b.hosts.map(h => {
                const p = paths?.[h.host];
                return { host: h.host, prio: h.host === b.prio_path, known: Boolean(p && p.scsi_cmds !== null),
                         read: p?.read_mb || 0, write: p?.write_mb || 0 };
            })} />
            <PathsTable b={b} paths={paths} />
            <DescriptionList isCompact isHorizontal columnModifier={{ lg: "2Col" }} className="pf-v5-u-mt-md"
                             horizontalTermWidthModifier={{ default: "20ch" }}>
                {item(_("GBID"), <span className="gb-mono">{b.gbid}</span>)}
                {item(_("Preallocation"), b.prealloc || "—")}
                {item(_("CHAP"), b.auth.enabled ? format(_("enabled, user $0"), b.auth.username) : _("disabled"))}
                {item(_("I/O timeout"), b.io_timeout_sec ? format(_("$0 s"), b.io_timeout_sec) : _("default"))}
                {item(_("Ring buffer"), b.ring_buffer_mb ? format(_("$0 MiB"), b.ring_buffer_mb) : _("default"))}
                {item(_("Block size"), b.block_size ? format(_("$0 bytes"), b.block_size) : _("default"))}
                {b.resize_failed_on.length > 0 &&
                    item(_("Resize failed on"), b.resize_failed_on.map(r => `${r.host} (${r.size})`).join(", "))}
            </DescriptionList>
        </>
    );
}

/* the long operation that runs on a block, as its state */
const RUNNING = {
    create: _("creating"),
    delete: _("deleting"),
    "modify-size": _("resizing"),
};

function RunningLabel({ op, fallback }) {
    const text = RUNNING[op.operation] || op.operation || fallback;
    const pct = op.step?.percent;
    return <StateLabel state="running" text={pct !== null && pct !== undefined ? `${text} ${pct}%` : text} />;
}

/* the hosts that may export a new block: the hosts of the volume and of its bricks */
function candidateHosts(version, volumeInfo) {
    const known = version?.volume?.hosts || [];
    const hosts = known.map(h => ({ host: h.host, up: h.daemon === "up" || h.daemon === "old-version" }));
    for (const b of volumeInfo?.bricks || []) {
        if (!hosts.some(h => h.host === b.host))
            hosts.push({ host: b.host, up: true });
    }
    return hosts;
}

/*
 * @version: /version of the volume, what all its hosts support; the
 * actions they do not support are not offered.
 */
export function BlocksTab({ volume, version }) {
    const { data, error, loading, reload } = usePoll(() => api.blocks(volume, true), [volume]);
    const { data: opData, reload: reloadOps } = usePoll(() => api.operations(volume), [volume], 3000);
    const [expanded, setExpanded] = useState({});
    const [dialog, setDialog] = useState(null);
    /* the counters more often while a block is open: its throughput chart */
    const anyOpen = Object.values(expanded).some(Boolean);
    const { data: pathData, error: pathError, history } = useIoHistory(volume, anyOpen);

    const current = opData?.current || null;
    const busyText = current && format(_("Another operation runs on this volume: $0"), operationText(current));
    const can = {
        create: hasFeature(version, "block_create"),
        resize: hasFeature(version, "block_resize"),
        delete: hasFeature(version, "block_delete"),
    };
    const daemonOf = host => version?.volume?.hosts?.find(h => h.host === host)?.daemon;

    const openCreate = async () => {
        setDialog({ kind: "create", loading: true });
        try {
            const info = await api.volume(volume);
            setDialog({ kind: "create", info });
        } catch (e) {
            setDialog({ kind: "create", info: { name: volume, type: null, free_bytes: null, bricks: [] }, error: e });
        }
    };
    const started = () => {
        reload();
        reloadOps();
    };
    const close = () => {
        setDialog(null);
        started();
    };

    const createButton = (
        <Tooltip content={busyText} trigger={busyText ? "mouseenter focus" : "manual"}>
            <Button id="gb-create-block" variant="primary" isAriaDisabled={Boolean(busyText)} onClick={openCreate}>
                {_("Create block device")}
            </Button>
        </Tooltip>
    );

    let dialogs = null;
    if (dialog?.kind === "create" && dialog.info) {
        dialogs = <CreateDialog volume={dialog.info} hosts={candidateHosts(version, dialog.info)}
                                onClose={close} onStarted={started} />;
    } else if (dialog?.kind === "resize") {
        dialogs = <ResizeDialog volume={volume} block={dialog.block} onClose={close} onStarted={started} />;
    } else if (dialog?.kind === "delete") {
        const b = dialog.block;
        dialogs = <DeleteDialog volume={volume} block={b} onClose={close} onStarted={started}
                                initiators={totals(pathData?.paths?.[b.name])?.initiators || []}
                                deadHosts={b.hosts.map(h => h.host).filter(h => daemonOf(h) === "unreachable")} />;
    }

    if (!data && loading)
        return <Loading />;
    if (!data)
        return <ErrorState error={error} />;
    if (!data.blocks.length) {
        return (
            <>
                <EmptyState>
                    <EmptyStateHeader titleText={_("No block devices")} headingLevel="h3" />
                    {can.create && <EmptyStateFooter>{createButton}</EmptyStateFooter>}
                </EmptyState>
                {dialogs}
            </>
        );
    }

    const blocks = [...data.blocks].sort((a, b) => a.name.localeCompare(b.name));
    const cols = [_("Name"), _("Size"), _("HA"), _("Paths"), _("Initiators"), _("I/O"), _("State")];
    const paths = pathData?.paths || {};
    const actions = b => {
        const busyTip = busyText ? { tooltipProps: { content: busyText }, isAriaDisabled: true } : {};
        const items = [];
        if (can.resize)
            items.push({ title: _("Resize"), onClick: () => setDialog({ kind: "resize", block: b }), ...busyTip });
        if (can.delete) {
            items.push({ title: _("Delete"), onClick: () => setDialog({ kind: "delete", block: b }),
                         isDanger: true, ...busyTip });
        }
        return items;
    };

    return (
        <>
            <StaleAlert error={error} />
            {pathError && !pathData &&
                <Alert isInline variant="warning" className="pf-v5-u-mb-md"
                       title={_("The paths and I/O counters of the hosts are not available")}>
                    {pathError.message}
                </Alert>}
            <div className="pf-v5-u-display-flex pf-v5-u-justify-content-space-between pf-v5-u-align-items-center pf-v5-u-mb-sm">
                <div className="pf-v5-u-display-flex pf-v5-u-align-items-center">
                    {can.create && createButton}
                    {busyText &&
                        <span className="pf-v5-u-ml-md pf-v5-u-color-200 pf-v5-u-font-size-sm">
                            {busyText}{" — "}
                            <Button variant="link" isInline
                                    onClick={() => cockpit.location.go([volume], { tab: "operations" })}>
                                {_("Operations")}
                            </Button>
                        </span>}
                </div>
                <IoLegend />
            </div>
            {dialogs}
            <Table aria-label={_("Block devices")} variant="compact">
                <Thead>
                    <Tr>
                        <Th screenReaderText={_("Details")} />
                        {cols.map(c => <Th key={c} modifier="wrap">{c}</Th>)}
                        <Th screenReaderText={_("Actions")} />
                    </Tr>
                </Thead>
                {blocks.map((b, i) => {
                    const open = Boolean(expanded[b.name]);
                    if (b.error) {
                        return (
                            <Tbody key={b.name}>
                                <Tr>
                                    <Td />
                                    <Td dataLabel={cols[0]}>{b.name}</Td>
                                    <Td colSpan={7}><StateLabel state="error" text={b.error.message} /></Td>
                                </Tr>
                            </Tbody>
                        );
                    }
                    const failed = b.failed_on.length;
                    const t = totals(paths[b.name]);
                    const op = current?.block === b.name ? current : null;
                    const rowActions = actions(b);
                    return (
                        <Tbody key={b.name} isExpanded={open}>
                            <Tr>
                                <Td expand={{ rowIndex: i, isExpanded: open,
                                              onToggle: () => setExpanded(e => ({ ...e, [b.name]: !open })) }} />
                                <Td dataLabel={cols[0]}>{b.name}</Td>
                                <Td dataLabel={cols[1]}>{formatBytes(b.size_bytes)}</Td>
                                <Td dataLabel={cols[2]}>{b.ha}</Td>
                                <Td dataLabel={cols[3]}><PathList b={b} /></Td>
                                <Td dataLabel={cols[4]}>{t ? t.initiators.length : "—"}</Td>
                                <Td dataLabel={cols[5]} width={15}>
                                    <Sparkline samples={history.blocks[b.name]} />
                                </Td>
                                <Td dataLabel={cols[6]} modifier="nowrap">
                                    {op
                                        ? <RunningLabel op={op} fallback={CREATE_STATES.in_progress} />
                                        : b.create_state && b.create_state !== "done"
                                            ? <StateLabel state={b.create_state === "failed" ? "failed" : "running"}
                                                          text={CREATE_STATES[b.create_state]} />
                                            : <StateLabel state={failed ? "error" : "active"}
                                                          text={failed ? _("degraded") : _("ok")} />}
                                </Td>
                                <Td isActionCell>
                                    {rowActions.length > 0 && <ActionsColumn items={rowActions} />}
                                </Td>
                            </Tr>
                            <Tr isExpanded={open}>
                                <Td colSpan={9}>
                                    <ExpandableRowContent>
                                        {open && <BlockDetails b={b} paths={paths[b.name]}
                                                               samples={history.blocks[b.name]} />}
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
