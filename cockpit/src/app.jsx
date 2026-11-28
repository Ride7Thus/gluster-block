/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * Pages: / the gluster volumes, /<volume>?tab=blocks|metrics|hosts|paths|operations
 * one block hosting volume. The API version is checked first: another major
 * version is shown, not used.
 */

/* global cockpit */

import React from "react";
import {
    Alert, Breadcrumb, BreadcrumbItem, Menu, MenuContent, MenuItem, MenuList, Page, PageSection, Tab,
    TabTitleText, Tabs, Title,
} from "@patternfly/react-core";
import { AngleDownIcon } from "@patternfly/react-icons";

import { api } from "./api.js";
import { BlocksTab } from "./blocks.jsx";
import { ErrorState, Loading } from "./common.jsx";
import { usePoll, useLocation } from "./hooks.js";
import { HostsTab } from "./hosts.jsx";
import { MetricsTab } from "./metrics.jsx";
import { OperationsTab } from "./operations.jsx";
import { PathsTab } from "./paths.jsx";
import { VolumesPage } from "./volumes.jsx";
import { API_MAJOR, _, apiCompatible, format } from "./util.js";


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

/*
 * The tabs of a volume. "Block devices" and "Hosts" have more than one view:
 * a menu under the tab on hover (or ArrowDown when it has the focus) picks
 * it, a click on the tab shows the first one.
 */
const GROUPS = [
    { key: "blocks", title: _("Block devices"),
      views: [{ key: "blocks", title: _("Devices") }, { key: "metrics", title: _("Metrics") }] },
    { key: "hosts", title: _("Hosts"),
      views: [{ key: "hosts", title: _("Hosts") }, { key: "paths", title: _("Prio paths") }] },
    { key: "operations", title: _("Operations"), views: [{ key: "operations", title: _("Operations") }] },
];
const GROUP_OF = Object.fromEntries(GROUPS.flatMap(g => g.views.map(v => [v.key, g])));

function VolumeTabs({ view, go }) {
    const [open, setOpen] = React.useState(null);
    const [left, setLeft] = React.useState(0);
    const buttons = React.useRef({});
    const bar = React.useRef(null);
    const timer = React.useRef(null);
    const menuRef = React.useRef(null);

    const show = key => {
        clearTimeout(timer.current);
        const b = buttons.current[key], r = bar.current;
        if (b && r)
            setLeft(b.getBoundingClientRect().left - r.getBoundingClientRect().left);
        setOpen(key);
    };
    /* a moment to move the pointer from the tab to the menu */
    const hide = () => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setOpen(null), 200);
    };
    React.useEffect(() => () => clearTimeout(timer.current), []);

    const group = GROUPS.find(g => g.key === open);
    const pick = key => {
        setOpen(null);
        go(key);
    };

    return (
        <div className="gb-volume-tabs" ref={bar}>
            {/* a click on the tab shows its first view, its menu stays while the pointer is there */}
            <Tabs activeKey={GROUP_OF[view].key} aria-label={_("Volume")}
                  onSelect={(e, key) => go(GROUPS.find(g => g.key === key).views[0].key)}>
                {GROUPS.map(g => {
                    const menu = g.views.length > 1;
                    return (
                        <Tab key={g.key} eventKey={g.key} ref={el => { buttons.current[g.key] = el }}
                             data-tab={g.key}
                             aria-haspopup={menu ? "menu" : undefined}
                             aria-expanded={menu ? open === g.key : undefined}
                             onMouseEnter={menu ? () => show(g.key) : undefined}
                             onMouseLeave={menu ? hide : undefined}
                             onKeyDown={menu ? e => {
                                 if (e.key === "ArrowDown") {
                                     e.preventDefault();
                                     show(g.key);
                                     setTimeout(() => menuRef.current?.querySelector("button")?.focus(), 0);
                                 } else if (e.key === "Escape") {
                                     setOpen(null);
                                 }
                             } : undefined}
                             title={
                                 <TabTitleText>
                                     {g.title}
                                     {menu && <AngleDownIcon className="gb-tab-caret" />}
                                 </TabTitleText>
                             } />
                    );
                })}
            </Tabs>
            {group &&
                <div className="gb-tab-menu" style={{ left }} ref={menuRef}
                     onMouseEnter={() => show(group.key)} onMouseLeave={hide}
                     onKeyDown={e => {
                         if (e.key === "Escape") {
                             setOpen(null);
                             buttons.current[group.key]?.focus();
                         }
                     }}>
                    <Menu onSelect={(e, key) => pick(key)} activeItemId={view} isPlain={false}>
                        <MenuContent>
                            <MenuList>
                                {group.views.map(v => (
                                    <MenuItem key={v.key} itemId={v.key} id={`gb-view-${v.key}`}
                                              isSelected={v.key === view}>
                                        {v.title}
                                    </MenuItem>
                                ))}
                            </MenuList>
                        </MenuContent>
                    </Menu>
                </div>}
        </div>
    );
}

function VolumePage({ volume, tab }) {
    /* what all hosts of the volume support: the actions offered */
    const { data: version } = usePoll(() => api.version(volume), [volume], 60000);
    const view = GROUP_OF[tab] ? tab : "blocks";
    const group = GROUP_OF[view];
    const go = key => cockpit.location.go([volume], { tab: key });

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
                <VolumeTabs view={view} go={go} />
            </PageSection>
            <PageSection>
                {/* the views that are not the first of their tab say what they are */}
                {group.views[0].key !== view &&
                    <Title headingLevel="h2" size="lg" className="pf-v5-u-mb-md">
                        {group.views.find(v => v.key === view).title}
                    </Title>}
                {view === "blocks" && <BlocksTab volume={volume} version={version} />}
                {view === "metrics" && <MetricsTab volume={volume} />}
                {view === "hosts" && <HostsTab volume={volume} version={version} />}
                {view === "paths" && <PathsTab volume={volume} version={version} />}
                {view === "operations" && <OperationsTab volume={volume} />}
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
