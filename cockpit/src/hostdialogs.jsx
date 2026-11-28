/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * Dialogs about the paths and hosts of a volume: move the prio path
 * (active/optimized) of a block, spread the prio paths over the hosts
 * (rebalance: the plan first), take a host into maintenance and back.
 */

import React, { useEffect, useState } from "react";
import { Alert, Button, Checkbox, List, ListItem, Modal, ModalVariant, Radio } from "@patternfly/react-core";
import { Table, Tbody, Td, Th, Thead, Tr } from "@patternfly/react-table";

import { api, isOperation } from "./api.js";
import { Loading } from "./common.jsx";
import { ChangeError, ChangeModal, Helper } from "./dialogs.jsx";
import { _, format } from "./util.js";

/* what gluster-blockd asks to confirm, with its text */
function ConfirmModal({ title, text, go, busy, onGo, onBack, onClose }) {
    return (
        <Modal variant={ModalVariant.medium} isOpen onClose={onClose} titleIconVariant="warning" title={title}
               actions={[
                   <Button key="go" variant="danger" isLoading={busy} isDisabled={busy} onClick={onGo}>{go}</Button>,
                   <Button key="back" variant="link" onClick={onBack}>{_("Back")}</Button>,
               ]}>
            <p className="gb-pre">{text}</p>
        </Modal>
    );
}

/* the states of the hosts of the volume: {addr: {daemon, maintenance, tcmu_runner}} */
export function hostStates(hostList) {
    return Object.fromEntries((hostList?.hosts || []).map(h => [h.host, h]));
}

/* ------------------------------------------------------------------------
 * prio path
 * ------------------------------------------------------------------------ */

/*
 * Move the prio path of @block (a Block of the API) to another of its
 * hosts; @states: hostStates(), @initial: the host to propose.
 */
export function PrioPathDialog({ volume, block, states, initial, onClose, onDone }) {
    const usable = h => states[h]?.daemon !== "unreachable" && (states[h]?.maintenance || "active") === "active";
    const hosts = block.hosts.map(h => h.host);
    const dead = hosts.filter(h => states[h]?.daemon === "unreachable");
    const [to, setTo] = useState(initial && usable(initial) ? initial : null);
    const [force, setForce] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [done, setDone] = useState(null);

    const ready = to && to !== block.prio_path && (!dead.length || force);

    const send = async () => {
        setBusy(true);
        setError(null);
        try {
            const b = await api.changeBlock(volume, block.name, force ? { prio_path: to, force: true } : { prio_path: to });
            setDone(b);
            onDone?.(b);
        } catch (e) {
            setError(e);
        } finally {
            setBusy(false);
        }
    };

    if (done) {
        return (
            <Modal variant={ModalVariant.small} isOpen onClose={onClose}
                   title={format(_("Prio path of $0"), block.name)}
                   actions={[<Button key="close" variant="secondary" onClick={onClose}>{_("Close")}</Button>]}>
                <Alert isInline variant="success" title={format(_("The prio path of $0 is $1 now"), block.name, done.prio_path)}>
                    {_("The initiators switch at their next path check.")}
                </Alert>
            </Modal>
        );
    }

    const note = h => {
        if (h === block.prio_path)
            return _("prio path now");
        if (states[h]?.daemon === "unreachable")
            return _("does not answer");
        if ((states[h]?.maintenance || "active") !== "active")
            return _("in maintenance");
        return null;
    };

    return (
        <Modal variant={ModalVariant.small} isOpen onClose={onClose}
               title={format(_("Prio path of $0"), block.name)}
               actions={[
                   <Button key="move" variant="primary" isLoading={busy} isDisabled={busy || !ready} onClick={send}>
                       {_("Move prio path")}
                   </Button>,
                   <Button key="cancel" variant="link" onClick={onClose}>{_("Cancel")}</Button>,
               ]}>
            <ChangeError error={error} />
            <p className="pf-v5-u-mb-md">
                {_("The host of the prio path gets the active/optimized ALUA state, the others active/non-optimized.")}
            </p>
            {hosts.map(h => (
                <Radio key={h} id={`gb-prio-${h}`} name="gb-prio" isChecked={to === h}
                       isDisabled={!usable(h) || h === block.prio_path} onChange={() => setTo(h)}
                       label={note(h) ? `${h} (${note(h)})` : h} />
            ))}
            {dead.length > 0 &&
                <Checkbox id="gb-prio-force" className="pf-v5-u-mt-md" isChecked={force}
                          onChange={(e, on) => setForce(on)}
                          label={format(_("Skip the hosts that do not answer: $0"), dead.join(", "))}
                          description={_("Reload the block there once they are back.")} />}
        </Modal>
    );
}

/* ------------------------------------------------------------------------
 * rebalance
 * ------------------------------------------------------------------------ */

/* how many prio paths each host has before the moves of @plan */
function before(plan) {
    const now = { ...plan.prio_paths };
    for (const m of plan.moves) {
        if (m.to in now)
            now[m.to]--;
        if (m.from in now)
            now[m.from]++;
    }
    return now;
}

export function RebalanceDialog({ volume, states, onClose, onStarted }) {
    const [plan, setPlan] = useState(null);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);
    const [started, setStarted] = useState(null);
    const [nothing, setNothing] = useState(false);

    useEffect(() => {
        api.rebalance(volume, true).then(setPlan, setError);
    }, [volume]);

    const run = async () => {
        setBusy(true);
        setError(null);
        try {
            const answer = await api.rebalance(volume, false);
            if (isOperation(answer)) {
                setStarted(answer);
                onStarted?.(answer);
            } else {
                setNothing(true);     /* someone else levelled them meanwhile */
            }
        } catch (e) {
            setError(e);
        } finally {
            setBusy(false);
        }
    };

    const moves = plan?.moves || [];
    const left = Object.keys(states).filter(h => plan && !(h in plan.prio_paths));
    const now = plan ? before(plan) : {};
    const even = plan && (!moves.length || nothing);

    return (
        <ChangeModal title={_("Rebalance prio paths")} progressTitle={_("Rebalancing prio paths")}
                     volume={volume} started={started} onClose={onClose}
                     done={<Alert isInline variant="success" className="pf-v5-u-mt-md"
                                  title={format(_("$0 prio paths moved"), moves.length)}>
                         {_("The initiators switch at their next path check.")}
                     </Alert>}
                     actions={even || !plan
                         ? [<Button key="close" variant="secondary" onClick={onClose}>{_("Close")}</Button>]
                         : [
                             <Button key="run" variant="primary" isLoading={busy} isDisabled={busy} onClick={run}>
                                 {format(_("Move $0 prio paths"), moves.length)}
                             </Button>,
                             <Button key="cancel" variant="link" onClick={onClose}>{_("Cancel")}</Button>,
                         ]}>
            <ChangeError error={error} />
            {!plan && !error && <Loading />}
            {even &&
                <Alert isInline variant="info" title={_("The prio paths are spread evenly: nothing to move.")} />}
            {plan && !even &&
                <>
                    <p className="pf-v5-u-mb-sm">
                        {_("Prio paths on hosts that do not answer move first, then they are levelled. A block moves only to one of its own hosts.")}
                    </p>
                    <Table aria-label={_("Moves")} variant="compact" className="pf-v5-u-mb-md">
                        <Thead>
                            <Tr><Th>{_("Block")}</Th><Th>{_("From")}</Th><Th>{_("To")}</Th></Tr>
                        </Thead>
                        <Tbody>
                            {moves.map(m => (
                                <Tr key={m.name}>
                                    <Td dataLabel={_("Block")}>{m.name}</Td>
                                    <Td dataLabel={_("From")}>{m.from}</Td>
                                    <Td dataLabel={_("To")}>{m.to}</Td>
                                </Tr>
                            ))}
                        </Tbody>
                    </Table>
                </>}
            {plan && Object.keys(plan.prio_paths).length > 0 &&
                <Table aria-label={_("Prio paths per host")} variant="compact">
                    <Thead>
                        <Tr><Th>{_("Host")}</Th><Th>{_("Prio paths now")}</Th><Th>{_("After")}</Th></Tr>
                    </Thead>
                    <Tbody>
                        {Object.entries(plan.prio_paths).map(([h, n]) => (
                            <Tr key={h}>
                                <Td dataLabel={_("Host")}>{h}</Td>
                                <Td dataLabel={_("Prio paths now")}>{now[h]}</Td>
                                <Td dataLabel={_("After")}>{n === now[h] ? n : <b>{n}</b>}</Td>
                            </Tr>
                        ))}
                    </Tbody>
                </Table>}
            {left.length > 0 &&
                <Helper>{format(_("Left out (in maintenance or not answering): $0"), left.join(", "))}</Helper>}
        </ChangeModal>
    );
}

/* ------------------------------------------------------------------------
 * maintenance
 * ------------------------------------------------------------------------ */

/* @host: a Host of the API (hosts list); @action: start or stop */
export function MaintenanceDialog({ volume, host, action, onClose, onStarted }) {
    const start = action === "start";
    const [force, setForce] = useState(false);
    const [rebalance, setRebalance] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [confirm, setConfirm] = useState(null);
    const [started, setStarted] = useState(null);
    const [detail, setDetail] = useState(null);

    useEffect(() => {
        if (start)
            api.host(volume, host.host).then(setDetail, () => setDetail(null));
    }, [volume, host.host, start]);

    const send = async confirmed => {
        const change = { action };
        if (force)
            change.force = true;
        if (!start)
            change.rebalance = rebalance;
        if (confirmed)
            change.confirm = true;
        setBusy(true);
        setError(null);
        try {
            const answer = await api.maintenance(volume, host.host, change);
            setConfirm(null);
            setStarted(answer);
            onStarted?.(answer);
        } catch (e) {
            if (e.code === "confirm_required")
                setConfirm(e.message);
            else
                setError(e);
        } finally {
            setBusy(false);
        }
    };

    if (confirm) {
        return <ConfirmModal title={format(_("Force maintenance of $0"), host.host)} text={confirm}
                             go={_("Start anyway")} busy={busy} onGo={() => send(true)}
                             onBack={() => setConfirm(null)} onClose={onClose} />;
    }

    const prio = (detail?.block_states || []).filter(b => b.alua === "ao");
    const tcmuDown = !start && host.tcmu_runner !== "running";

    return (
        <ChangeModal title={format(start ? _("Start maintenance of $0") : _("Stop maintenance of $0"), host.host)}
                     progressTitle={format(start ? _("$0 enters maintenance") : _("$0 leaves maintenance"), host.host)}
                     volume={volume} started={started} onClose={onClose}
                     done={<Alert isInline variant="success" className="pf-v5-u-mt-md"
                                  title={format(start ? _("$0 is in maintenance") : _("$0 is back in service"), host.host)}>
                         {start
                             ? _("Its TPGs are disabled, also after a reboot. Do the work, then stop the maintenance.")
                             : _("Its TPGs are enabled, the initiators use its paths again.")}
                     </Alert>}
                     actions={[
                         <Button key="go" variant={start && force ? "danger" : "primary"} isLoading={busy}
                                 isDisabled={busy} onClick={() => send(false)}>
                             {start ? _("Start maintenance") : _("Stop maintenance")}
                         </Button>,
                         <Button key="cancel" variant="link" onClick={onClose}>{_("Cancel")}</Button>,
                     ]}>
            <ChangeError error={error} />
            {error && !force && ["refused", "host_unreachable"].includes(error.code) &&
                <div className="pf-v5-u-mb-md">
                    <Helper>{_("Force skips this check, gluster-blockd then shows what it skips and asks first.")}</Helper>
                </div>}
            {start
                ? <>
                    <p>{format(_("Only for the block devices of volume $0, do it for every volume the host serves."), volume)}</p>
                    <List component="ol" className="pf-v5-u-my-md">
                        <ListItem>{format(_("The prio paths of $0 move to the other hosts of each block ($1 now)."),
                                          host.host, detail ? prio.length : "…")}</ListItem>
                        <ListItem>{_("gluster-blockd waits until the initiators do no more I/O through its LUNs.")}</ListItem>
                        <ListItem>{_("Its TPGs are disabled; they stay disabled over a reboot.")}</ListItem>
                    </List>
                    {prio.length > 0 &&
                        <Helper>{format(_("Prio paths on it now: $0"), prio.map(b => b.name).join(", "))}</Helper>}
                    <Checkbox id="gb-maint-force" className="pf-v5-u-mt-md" isChecked={force}
                              onChange={(e, on) => setForce(on)}
                              label={_("Force: skip the checks and the wait for idle I/O")}
                              description={_("Initiators that still do I/O through the host fail over, blocks without another path get I/O errors.")} />
                </>
                : <>
                    <p>{format(_("The TPGs of $0 are enabled again with the ALUA states of now: prio paths moved while it was out stay where they are."), host.host)}</p>
                    <Checkbox id="gb-maint-rebalance" className="pf-v5-u-mt-md" isChecked={rebalance}
                              onChange={(e, on) => setRebalance(on)}
                              label={_("Spread the prio paths again afterwards")} />
                    {tcmuDown &&
                        <Checkbox id="gb-maint-force" className="pf-v5-u-mt-md" isChecked={force}
                                  onChange={(e, on) => setForce(on)}
                                  label={_("Skip the tcmu-runner check")}
                                  description={format(_("tcmu-runner is $0 on the host: its LUNs can not do I/O until it runs."),
                                                      host.tcmu_runner || _("unknown"))} />}
                </>}
        </ChangeModal>
    );
}
