/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * The running or the last long operation of a volume: only one runs at a time.
 */

/* global cockpit */

import React from "react";
import {
    Alert, Button, Card, CardBody, CardTitle, DescriptionList, DescriptionListDescription,
    DescriptionListGroup, DescriptionListTerm, EmptyState, EmptyStateHeader, Progress, Tooltip,
} from "@patternfly/react-core";

import { api } from "./api.js";
import { ErrorState, Loading, StaleAlert, StateLabel } from "./common.jsx";
import { usePoll } from "./hooks.js";
import { _, format, formatBytes, formatDuration, formatTime } from "./util.js";

const STATES = {
    running: _("running"),
    succeeded: _("succeeded"),
    failed: _("failed"),
    interrupted: _("interrupted"),
};

const NAMES = {
    create: _("create"),
    delete: _("delete"),
    "modify-size": _("resize"),
    rebalance: _("rebalance"),
    "maintenance-start": _("maintenance start"),
    "maintenance-stop": _("maintenance stop"),
};

/* "resize db-data": what an operation does, for people */
export function operationText(op) {
    const name = NAMES[op.operation] || op.operation || "?";
    return op.block ? `${name} ${op.block}` : name;
}

/*
 * The operation that runs on @volume now (polled every 3 s): changes wait
 * for it. busyText says which, for the disabled buttons.
 */
export function useVolumeOps(volume) {
    const { data, reload } = usePoll(() => api.operations(volume), [volume], 3000);
    const current = data?.current || null;
    const busyText = current ? format(_("Another operation runs on this volume: $0"), operationText(current)) : null;
    return { current, busyText, reload };
}

/* @node with @text as tooltip while there is one (an empty tooltip stays stuck on focus) */
export function WaitTip({ text, children }) {
    return text ? <Tooltip content={text}>{children}</Tooltip> : children;
}

/* next to the buttons that wait: what runs, a link to it */
export function BusyNote({ volume, text }) {
    if (!text)
        return null;
    return (
        <span className="pf-v5-u-ml-md pf-v5-u-color-200 pf-v5-u-font-size-sm">
            {text}{" — "}
            <Button variant="link" isInline onClick={() => cockpit.location.go([volume], { tab: "operations" })}>
                {_("Operations")}
            </Button>
        </span>
    );
}

export function OperationCard({ op, title }) {
    const item = (term, value) => (
        <DescriptionListGroup>
            <DescriptionListTerm>{term}</DescriptionListTerm>
            <DescriptionListDescription>{value}</DescriptionListDescription>
        </DescriptionListGroup>
    );
    const end = op.finished_at || (op.state === "running" ? Date.now() / 1000 : op.updated_at);

    return (
        <Card isCompact className="pf-v5-u-mb-md">
            <CardTitle>
                {title} <StateLabel state={op.state} text={STATES[op.state]} />
            </CardTitle>
            <CardBody>
                {op.step && op.state === "running" &&
                    <Progress className="pf-v5-u-mb-md" value={op.step.percent ?? 0}
                              title={op.step.name || op.phase}
                              label={op.step.remaining_sec
                                  ? format(_("$0% — $1 left"), op.step.percent, formatDuration(op.step.remaining_sec))
                                  : `${op.step.percent ?? 0}%`} />}
                {op.error &&
                    <Alert isInline variant="danger" className="pf-v5-u-mb-md"
                           title={op.error.message || format(_("error $0"), op.error.errno)} />}
                <DescriptionList isCompact isHorizontal columnModifier={{ lg: "2Col" }}
                                 horizontalTermWidthModifier={{ default: "20ch" }}>
                    {item(_("Operation"), op.operation ? NAMES[op.operation] || op.operation : "—")}
                    {item(_("Block"), op.block || "—")}
                    {item(_("Phase"), op.phase || "—")}
                    {item(_("Node"), op.node || "—")}
                    {op.size_bytes && item(_("Size"), formatBytes(op.size_bytes))}
                    {op.allocated && item(_("Allocated"), op.allocated)}
                    {item(_("Started"), formatTime(op.started_at))}
                    {item(_("Duration"), op.started_at ? formatDuration(end - op.started_at) : "—")}
                    {item(_("ID"), <span className="gb-mono">{op.id || "—"}</span>)}
                </DescriptionList>
            </CardBody>
        </Card>
    );
}

export function OperationsTab({ volume }) {
    /* faster while something runs */
    const { data, error, loading } = usePoll(() => api.operations(volume), [volume], 3000);

    if (!data && loading)
        return <Loading />;
    if (!data)
        return <ErrorState error={error} />;

    return (
        <>
            <StaleAlert error={error} />
            {data.current && <OperationCard op={data.current} title={_("Running operation")} />}
            {data.last && <OperationCard op={data.last} title={_("Last operation")} />}
            {!data.current && !data.last &&
                <EmptyState><EmptyStateHeader titleText={_("No operations yet")} headingLevel="h3" /></EmptyState>}
        </>
    );
}
