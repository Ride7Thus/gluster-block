/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * The paths of a volume (a view of the Hosts tab): each host with a row per
 * block it exports, the ALUA state of the block on that host as configfs
 * of the host has it (prio = active/optimized, ano = active/non-optimized).
 * A prio path that configfs and the metadata (PRIOPATH) disagree on is
 * marked. Above it the prio paths of each host; rebalance levels them, a
 * click on an ano path makes it the prio path of its block.
 */

import React, { useState } from "react";
import {
    Button, Card, CardBody, CardHeader, CardTitle, EmptyState, EmptyStateHeader, Label, Tooltip,
} from "@patternfly/react-core";
import { ExclamationTriangleIcon } from "@patternfly/react-icons";
import { ActionsColumn, Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";

import { api } from "./api.js";
import { ErrorState, Loading, StaleAlert } from "./common.jsx";
import { PrioPathDialog, RebalanceDialog, hostStates } from "./hostdialogs.jsx";
import { usePoll } from "./hooks.js";
import { useIoHistory } from "./iohistory.js";
import { BusyNote, WaitTip, useVolumeOps } from "./operations.jsx";
import { _, format, hasFeature } from "./util.js";

/* the state of block @b on host @h: what the cell shows */
function cellState(b, h, p, states) {
    if (!b.hosts.some(x => x.host === h))
        return null;
    const st = states[h] || {};
    if (st.daemon === "unreachable" || p?.daemon === "unreachable")
        return { kind: "down", text: _("no answer"), color: "red" };
    if (b.failed_on.includes(h))
        return { kind: "failed", text: _("failed"), color: "red" };
    if (!p || !p.alua)
        return { kind: "none", text: _("no path"), color: "grey" };
    if (p.tpg_enabled === false)
        return { kind: "disabled", text: _("disabled"), color: "orange" };
    if (p.alua === "ao")
        return { kind: "ao", text: _("prio"), color: "blue" };
    return { kind: "ano", text: _("ano"), color: "grey" };
}

export function PathsTab({ volume, version }) {
    const { data, error, loading, reload } = usePoll(() => api.blocks(volume, true), [volume]);
    const { data: hostData, reload: reloadHosts } = usePoll(() => api.hosts(volume), [volume]);
    const { data: pathData, reload: reloadPaths } = useIoHistory(volume, false);
    const { busyText, reload: reloadOps } = useVolumeOps(volume);
    const [dialog, setDialog] = useState(null);

    const can = { prio: hasFeature(version, "prio_path"), rebalance: hasFeature(version, "rebalance") };
    const changed = () => {
        reload();
        reloadHosts();
        reloadPaths();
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
    if (!data.blocks.length)
        return <EmptyState><EmptyStateHeader titleText={_("No block devices")} headingLevel="h3" /></EmptyState>;

    const states = hostStates(hostData);
    const hosts = hostData?.hosts?.map(h => h.host) ||
        [...new Set(data.blocks.flatMap(b => (b.hosts || []).map(h => h.host)))];
    const blocks = data.blocks.filter(b => !b.error).sort((a, b) => a.name.localeCompare(b.name));
    const paths = pathData?.paths || {};
    /* prio paths per host as configfs has them, and the even share of the hosts that may take them */
    const prioOf = h => blocks.filter(b => paths[b.name]?.[h]?.alua === "ao").length;
    const takers = hosts.filter(h => states[h]?.daemon !== "unreachable" && (states[h]?.maintenance || "active") === "active");
    const even = takers.length ? blocks.length / takers.length : 0;
    const busy = Boolean(busyText);

    return (
        <>
            <StaleAlert error={error} />
            <div className="pf-v5-u-display-flex pf-v5-u-align-items-center pf-v5-u-mb-sm">
                {can.rebalance &&
                    <WaitTip text={busyText}>
                        <Button id="gb-rebalance" variant="secondary" isAriaDisabled={busy}
                                onClick={() => setDialog({ kind: "rebalance" })}>
                            {_("Rebalance prio paths")}
                        </Button>
                    </WaitTip>}
                <BusyNote volume={volume} text={busyText} />
            </div>
            {dialog?.kind === "rebalance" &&
                <RebalanceDialog volume={volume} states={states} onClose={close} onStarted={changed} />}
            {dialog?.kind === "prio" &&
                <PrioPathDialog volume={volume} block={dialog.block} states={states} initial={dialog.host}
                                onClose={close} onDone={changed} />}
            {/* the prio paths of each host: how even they are */}
            <Card isCompact className="pf-v5-u-mb-md gb-prio-hosts">
                <CardHeader><CardTitle component="h3">{_("Prio paths per host")}</CardTitle></CardHeader>
                <CardBody className="pf-v5-u-display-flex pf-v5-u-flex-wrap">
                    {hosts.map(h => {
                        const off = takers.includes(h) && Math.abs(prioOf(h) - even) >= 1.5;
                        const out = (states[h]?.maintenance || "active") !== "active";
                        return (
                            <span key={h} className={`pf-v5-u-mr-xl ${off ? "pf-v5-u-warning-color-200" : ""}`}
                                  title={off ? _("uneven") : undefined}>
                                {h} — <b>{prioOf(h)}</b>
                                {out && <span className="pf-v5-u-color-200"> ({_("maintenance")})</span>}
                            </span>
                        );
                    })}
                </CardBody>
            </Card>
            <Table aria-label={_("Paths")} variant="compact" isStickyHeader className="gb-matrix">
                <Thead>
                    <Tr>
                        <Th width={30}>{_("Hosts")}</Th>
                        <Th width={30}>{_("Block devices")}</Th>
                        <Th>{_("Priority")}</Th>
                        <Th screenReaderText={_("Actions")} />
                    </Tr>
                </Thead>
                {hosts.map(h => {
                    /* the blocks this host exports, with the state of their path on it */
                    const mine = blocks.filter(b => b.hosts.some(x => x.host === h));
                    if (!mine.length)
                        return null;
                    return (
                        <Tbody key={h} className="gb-block-group">
                            {mine.map((b, i) => {
                                const s = cellState(b, h, paths[b.name]?.[h], states);
                                /* configfs and the metadata disagree about the prio path */
                                const odd = (s.kind === "ao") !== (b.prio_path === h) && ["ao", "ano"].includes(s.kind);
                                const clickable = s.kind === "ano" && can.prio && takers.includes(h) && !busy;
                                const out = (states[h]?.maintenance || "active") !== "active";
                                return (
                                    <Tr key={b.name}>
                                        {i === 0 &&
                                            <Td dataLabel={_("Hosts")} rowSpan={mine.length} className="gb-block-name">
                                                <div>{h}</div>
                                                {out &&
                                                    <div className="pf-v5-u-font-size-sm pf-v5-u-font-weight-normal pf-v5-u-color-200">
                                                        {_("maintenance")}
                                                    </div>}
                                            </Td>}
                                        <Td dataLabel={_("Block devices")} className="gb-host-cell">{b.name}</Td>
                                        <Td dataLabel={_("Priority")}>
                                            {clickable
                                                ? <Tooltip content={format(_("Make $0 the prio path of $1"), h, b.name)}>
                                                    <Label isCompact color={s.color}
                                                           onClick={() => setDialog({ kind: "prio", block: b, host: h })}>
                                                        {s.text}
                                                    </Label>
                                                </Tooltip>
                                                : <Label isCompact color={s.color}>{s.text}</Label>}
                                            {odd &&
                                                <Tooltip content={format(_("The metadata says the prio path is $0"), b.prio_path || "—")}>
                                                    <ExclamationTriangleIcon className="pf-v5-u-ml-xs pf-v5-u-warning-color-100"
                                                                             aria-label={_("metadata differs")} />
                                                </Tooltip>}
                                        </Td>
                                        <Td isActionCell>
                                            {can.prio && b.hosts.length > 1 &&
                                                <ActionsColumn items={[{
                                                    title: _("Move prio path"),
                                                    onClick: () => setDialog({ kind: "prio", block: b }),
                                                    ...(busy ? { tooltipProps: { content: busyText }, isAriaDisabled: true } : {}),
                                                }]} />}
                                        </Td>
                                    </Tr>
                                );
                            })}
                        </Tbody>
                    );
                })}
            </Table>
            <p className="pf-v5-u-mt-sm pf-v5-u-color-200 pf-v5-u-font-size-sm">
                {_("prio: active/optimized, the path the initiators use; ano: active/non-optimized, standby.")}
                {can.prio && !busy && " " + _("Click an ano path to make it the prio path of its block.")}
            </p>
        </>
    );
}
