/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * Pages: / the gluster volumes, /<volume>?tab=blocks|hosts|operations one
 * block hosting volume. The API version is checked first: another major
 * version is shown, not used.
 */

/* global cockpit */

import React from "react";
import {
    Alert, Breadcrumb, BreadcrumbItem, Page, PageSection, Tab, TabTitleText, Tabs, Title,
} from "@patternfly/react-core";

import { api } from "./api.js";
import { BlocksTab } from "./blocks.jsx";
import { ErrorState, Loading } from "./common.jsx";
import { usePoll, useLocation } from "./hooks.js";
import { HostsTab } from "./hosts.jsx";
import { OperationsTab } from "./operations.jsx";
import { PathsTab } from "./paths.jsx";
import { VolumesPage } from "./volumes.jsx";
import { API_MAJOR, _, apiCompatible, format } from "./util.js";

const TABS = ["blocks", "hosts", "paths", "operations"];

/* hosts of the volume that run an older gluster-blockd or do not answer */
function VersionAlerts({ version }) {
    const hosts = version?.volume?.hosts || [];
    const old = hosts.filter(h => h.daemon === "old-version");
    const down = hosts.filter(h => h.daemon !== "up" && h.daemon !== "old-version");
    return (
        <>
            {old.length > 0 &&
                <Alert isInline variant="warning" className="pf-v5-u-mb-md"
                       title={format(_("Hosts with an older gluster-blockd: $0"), old.map(h => h.host).join(", "))}>
                    {_("Actions these hosts do not support are not offered. Upgrade them to use all of them.")}
                </Alert>}
            {down.length > 0 &&
                <Alert isInline variant="danger" className="pf-v5-u-mb-md"
                       title={format(_("Hosts that do not answer: $0"), down.map(h => h.host).join(", "))} />}
        </>
    );
}

function VolumePage({ volume, tab }) {
    /* what all hosts of the volume support: the actions offered */
    const { data: version } = usePoll(() => api.version(volume), [volume], 60000);
    const active = TABS.includes(tab) ? tab : "blocks";
    const select = (e, key) => cockpit.location.go([volume], { tab: key });

    return (
        <>
            <PageSection variant="light" className="pf-v5-u-pb-0">
                <Breadcrumb className="pf-v5-u-mb-md">
                    <BreadcrumbItem to="#" onClick={e => { e.preventDefault(); cockpit.location.go([]) }}>
                        {_("Gluster volumes")}
                    </BreadcrumbItem>
                    <BreadcrumbItem isActive>{volume}</BreadcrumbItem>
                </Breadcrumb>
                <Title headingLevel="h1" className="pf-v5-u-mb-md">{volume}</Title>
                <VersionAlerts version={version} />
                <Tabs activeKey={active} onSelect={select} aria-label={_("Volume")}>
                    <Tab eventKey="blocks" title={<TabTitleText>{_("Block devices")}</TabTitleText>} />
                    <Tab eventKey="hosts" title={<TabTitleText>{_("Hosts")}</TabTitleText>} />
                    <Tab eventKey="paths" title={<TabTitleText>{_("Prio paths")}</TabTitleText>} />
                    <Tab eventKey="operations" title={<TabTitleText>{_("Operations")}</TabTitleText>} />
                </Tabs>
            </PageSection>
            <PageSection>
                {active === "blocks" && <BlocksTab volume={volume} version={version} />}
                {active === "hosts" && <HostsTab volume={volume} version={version} />}
                {active === "paths" && <PathsTab volume={volume} version={version} />}
                {active === "operations" && <OperationsTab volume={volume} />}
            </PageSection>
        </>
    );
}

export function App() {
    const { path, options } = useLocation();
    const [interval, setInterval] = React.useState(60000);
    const { data: version, error, loading } = usePoll(() => api.version(), [], interval);

    /* without administrative access ask again soon: the user may turn it on */
    React.useEffect(() => {
        setInterval(error?.code === "access_denied" && !version ? 3000 : 60000);
    }, [error, version]);

    let body;
    if (!version && loading) {
        body = <PageSection><Loading /></PageSection>;
    } else if (!version) {
        body = <PageSection><ErrorState error={error} title={_("gluster-block is not available")} /></PageSection>;
    } else if (!apiCompatible(version)) {
        body = (
            <PageSection>
                <Alert variant="danger" title={_("Incompatible gluster-block-api")}>
                    {format(_("gluster-block-apid speaks API $0, this plugin needs API $1.x. Install versions that match."),
                            version.api_version, API_MAJOR)}
                </Alert>
            </PageSection>
        );
    } else if (path.length === 0) {
        body = <PageSection><VolumesPage /></PageSection>;
    } else {
        body = <VolumePage volume={path[0]} tab={options.tab} />;
    }

    return <Page>{body}</Page>;
}
