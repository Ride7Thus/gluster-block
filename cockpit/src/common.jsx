/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 */

import React from "react";
import {
    Alert, Bullseye, EmptyState, EmptyStateBody, EmptyStateHeader, EmptyStateIcon,
    Label, Spinner,
} from "@patternfly/react-core";
import { ExclamationCircleIcon } from "@patternfly/react-icons";

import { _ } from "./util.js";

export function Loading() {
    return <Bullseye className="pf-v5-u-p-xl"><Spinner aria-label={_("Loading")} /></Bullseye>;
}

/* what the user can do about an error of the API */
function hint(error) {
    switch (error?.code) {
    case "apid_unavailable":
        return _("gluster-block-apid does not answer. Install gluster-block-api and run: systemctl enable --now gluster-block-apid");
    case "access_denied":
        return _("Managing gluster-block needs administrative access.");
    case "daemon_unavailable":
        return _("gluster-blockd does not answer on this node: systemctl status gluster-blockd");
    case "daemon_incompatible":
        return _("gluster-blockd is older than gluster-block-apid: restart or upgrade gluster-blockd.");
    default:
        return null;
    }
}

/* a whole page that can not be shown */
export function ErrorState({ error, title }) {
    return (
        <EmptyState>
            <EmptyStateHeader titleText={title || _("Can not get the data")} headingLevel="h2"
                              icon={<EmptyStateIcon icon={ExclamationCircleIcon} />} />
            <EmptyStateBody>
                <p>{error?.message || String(error)}</p>
                {hint(error) && <p>{hint(error)}</p>}
            </EmptyStateBody>
        </EmptyState>
    );
}

/* a refresh that failed while older data is shown */
export function StaleAlert({ error }) {
    if (!error)
        return null;
    return (
        <Alert isInline variant="warning" className="pf-v5-u-mb-md"
               title={_("Refresh failed, the data shown may be old")}>
            {error.message} {hint(error)}
        </Alert>
    );
}

const STATE_COLORS = {
    up: "green",
    active: "green",
    running: "blue",
    succeeded: "green",
    started: "green",
    entering: "orange",
    leaving: "orange",
    maintenance: "orange",
    stopped: "grey",
    unreachable: "red",
    "old-version": "orange",
    error: "red",
    failed: "red",
    interrupted: "red",
};

/* text of the states the API reports as they are: gluster volume status */
const STATE_TEXT = {
    started: _("started"),
    stopped: _("stopped"),
    created: _("created"),
};

/* a state as a colored label */
export function StateLabel({ state, text }) {
    if (!state)
        return <span>—</span>;
    return <Label isCompact color={STATE_COLORS[state] || "grey"}>{text || STATE_TEXT[state] || state}</Label>;
}
