/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * The gluster volumes of the cluster.
 */

/* global cockpit */

import React from "react";
import { Button, Card, CardBody, CardHeader, CardTitle, Label, Progress, ProgressMeasureLocation,
    ProgressSize, ProgressVariant, Tooltip } from "@patternfly/react-core";
import { ExchangeAltIcon } from "@patternfly/react-icons";
import { Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";

import { api } from "./api.js";
import { ErrorState, Loading, StaleAlert, StateLabel } from "./common.jsx";
import { usePoll, useStoredToggle } from "./hooks.js";
import { _, format, formatBytes } from "./util.js";

const SPACE_FORMAT_KEY = "gluster-block:space-format";

/* used space of a volume on one line: a bar with the percentage, or text */
export function Space({ v, fmt }) {
    if (!v.size_bytes)
        return "—";
    const pct = Math.round(100 * v.used_bytes / v.size_bytes);
    const text = format(_("$0 free of $1"), formatBytes(v.free_bytes), formatBytes(v.size_bytes));
    if (fmt === "text")
        return <span className="pf-v5-u-text-nowrap">{`${text} (${format(_("$0% used"), pct)})`}</span>;
    return (
        <Tooltip content={text}>
            <Progress value={pct} size={ProgressSize.sm} measureLocation={ProgressMeasureLocation.outside}
                      variant={pct >= 95 ? ProgressVariant.danger : pct >= 85 ? ProgressVariant.warning : undefined}
                      aria-label={text} tabIndex={0} />
        </Tooltip>
    );
}

export function VolumesPage() {
    const { data, error, loading } = usePoll(() => api.volumes(), []);
    const [spaceFmt, toggleSpaceFmt] = useStoredToggle(SPACE_FORMAT_KEY, ["bar", "text"]);

    if (!data && loading)
        return <Loading />;
    if (!data)
        return <ErrorState error={error} />;

    const vols = [...data.volumes].sort((a, b) =>
        (b.block_hosting === true) - (a.block_hosting === true) || a.name.localeCompare(b.name));

    return (
        <Card>
            <CardHeader><CardTitle component="h2">{_("Gluster volumes")}</CardTitle></CardHeader>
            <CardBody>
                <StaleAlert error={error} />
                <Table aria-label={_("Gluster volumes")} variant="compact">
                    <Thead>
                        <Tr>
                            <Th>{_("Name")}</Th>
                            <Th>{_("Type")}</Th>
                            <Th>{_("Status")}</Th>
                            <Th>{_("Block devices")}</Th>
                            <Th width={30} modifier="nowrap">
                                <Button variant="plain" className="pf-v5-u-p-0 gb-th-toggle" onClick={toggleSpaceFmt}
                                        icon={<ExchangeAltIcon />} iconPosition="end"
                                        aria-label={spaceFmt === "bar" ? _("Space, show as text") : _("Space, show as bars")}>
                                    {_("Space")}
                                </Button>
                            </Th>
                        </Tr>
                    </Thead>
                    <Tbody>
                        {vols.map(v => (
                            <Tr key={v.name}>
                                <Td dataLabel={_("Name")}>
                                    {v.block_hosting
                                        ? <Button variant="link" isInline
                                                  onClick={() => cockpit.location.go([v.name])}>{v.name}</Button>
                                        : v.name}
                                </Td>
                                <Td dataLabel={_("Type")}>{v.type || "—"}</Td>
                                <Td dataLabel={_("Status")}><StateLabel state={v.status} /></Td>
                                <Td dataLabel={_("Block devices")}>
                                    {v.block_hosting === true && v.blocks}
                                    {v.block_hosting === false && <Label isCompact>{_("none")}</Label>}
                                    {v.block_hosting === null && (v.error || "—")}
                                </Td>
                                <Td dataLabel={_("Space")}><Space v={v} fmt={spaceFmt} /></Td>
                            </Tr>
                        ))}
                    </Tbody>
                </Table>
            </CardBody>
        </Card>
    );
}
