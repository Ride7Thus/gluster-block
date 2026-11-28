/*
 * Copyright (c) 2026 gluster-block contributors
 * This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
 *
 * Dialogs that change block devices: create, resize, delete. Each one
 * checks its input before it sends anything; the long operations go on in
 * gluster-blockd after the answer (202), the dialog then shows their
 * progress and may be closed, the operation stays in the Operations tab.
 */

import React, { useEffect, useState } from "react";
import {
    Alert, Button, Checkbox, CodeBlock, CodeBlockCode, ExpandableSection, Form, FormGroup, FormHelperText,
    FormSelect, FormSelectOption, HelperText, HelperTextItem, Modal, ModalVariant, Progress, ProgressVariant,
    Radio, TextInput,
} from "@patternfly/react-core";

import { api, isOperation } from "./api.js";
import { _, format, formatBytes, formatDuration } from "./util.js";

const NAME_RE = /^[A-Za-z0-9_-]{1,254}$/;
const UNITS = [["MiB", 1024 ** 2], ["GiB", 1024 ** 3], ["TiB", 1024 ** 4]];
const OP_POLL_MS = 1500;

/* ------------------------------------------------------------------------
 * pieces
 * ------------------------------------------------------------------------ */

export function Helper({ variant, children }) {
    return (
        <FormHelperText>
            <HelperText><HelperTextItem variant={variant}>{children}</HelperTextItem></HelperText>
        </FormHelperText>
    );
}

/* what to tell about a refused change: a title for its code, the text of the daemon */
const ERROR_TITLES = {
    volume_busy: _("Another operation runs on this volume"),
    refused: _("gluster-blockd refuses it"),
    host_unreachable: _("A host does not answer"),
    already_exists: _("A block device with this name exists"),
    no_space: _("Not enough space on the volume"),
    invalid_request: _("The request was refused"),
    block_not_found: _("The block device does not exist any more"),
    forbidden: _("Not allowed"),
};

export function ChangeError({ error }) {
    if (!error)
        return null;
    return (
        <Alert isInline variant="danger" className="pf-v5-u-mb-md"
               title={ERROR_TITLES[error.code] || _("The change failed")}>
            <span className="gb-pre">{error.message}</span>
        </Alert>
    );
}

/* a size as a number and a unit; @onChange gets the bytes, or null while not valid */
export function SizeInput({ id, initial, onChange, validated }) {
    const start = initial ? UNITS.slice().reverse().find(([, f]) => initial % f === 0) || UNITS[0] : UNITS[1];
    const [text, setText] = useState(initial ? String(initial / start[1]) : "");
    const [unit, setUnit] = useState(start[0]);

    const report = (t, u) => {
        const n = Number(t.replace(",", "."));
        const factor = UNITS.find(([name]) => name === u)[1];
        onChange(t.trim() && Number.isFinite(n) && n > 0 ? Math.round(n * factor) : null);
    };

    return (
        <div className="gb-size-input">
            <TextInput id={id} value={text} inputMode="decimal" validated={validated}
                       onChange={(e, t) => { setText(t); report(t, unit) }} />
            <FormSelect value={unit} aria-label={_("Unit")} className="gb-size-unit"
                        onChange={(e, u) => { setUnit(u); report(text, u) }}>
                {UNITS.map(([name]) => <FormSelectOption key={name} value={name} label={name} />)}
            </FormSelect>
        </div>
    );
}

/* poll operation @first.id of @volume while it runs */
function useOperation(volume, first) {
    const [op, setOp] = useState(first);
    const [error, setError] = useState(null);

    useEffect(() => {
        if (!first)
            return undefined;
        let stop = false;
        let timer = null;
        const tick = () => api.operation(volume, first.id).then(o => {
            if (stop)
                return;
            setOp(o);
            setError(null);
            if (o.state === "running")
                timer = setTimeout(tick, OP_POLL_MS);
        }, e => {
            if (stop)
                return;
            setError(e);
            timer = setTimeout(tick, OP_POLL_MS * 2);
        });
        timer = setTimeout(tick, 300);
        return () => {
            stop = true;
            clearTimeout(timer);
        };
    }, [volume, first]);

    return { op, error };
}

/* the progress of a running change and its end */
function OperationProgress({ volume, first, done }) {
    const { op, error } = useOperation(volume, first);
    const step = op?.step;
    const running = op?.state === "running";

    return (
        <>
            {running &&
                <Progress value={step?.percent ?? 0} title={op.phase || step?.name || _("running")}
                          measureLocation="outside"
                          label={step?.remaining_sec
                              ? format(_("$0% — $1 left"), step.percent ?? 0, formatDuration(step.remaining_sec))
                              : `${step?.percent ?? 0}%`}
                          aria-label={op.phase || _("running")} />}
            {running && op.allocated &&
                <p className="pf-v5-u-mt-sm pf-v5-u-color-200 pf-v5-u-font-size-sm">{op.allocated}</p>}
            {running &&
                <p className="pf-v5-u-mt-md pf-v5-u-color-200 pf-v5-u-font-size-sm">
                    {_("The operation goes on when this dialog is closed: it stays in the Operations tab.")}
                </p>}
            {op?.state === "succeeded" &&
                <>
                    <Progress value={100} title={_("done")} variant={ProgressVariant.success} measureLocation="outside" />
                    {done}
                </>}
            {(op?.state === "failed" || op?.state === "interrupted") &&
                <Alert isInline variant="danger" title={_("The operation failed")}>
                    {op.error?.message || format(_("error $0"), op.error?.errno ?? "?")}
                </Alert>}
            {error &&
                <Alert isInline variant="warning" className="pf-v5-u-mt-md"
                       title={_("Can not read the progress, the operation may still run")}>
                    {error.message}
                </Alert>}
        </>
    );
}

/* the frame of the dialogs: a form until it is sent, then the progress */
export function ChangeModal({ title, titleIconVariant, progressTitle, onClose, actions, started, volume, done, children }) {
    return (
        <Modal variant={ModalVariant.medium} isOpen onClose={onClose}
               title={started ? progressTitle : title} titleIconVariant={started ? undefined : titleIconVariant}
               actions={started
                   ? [<Button key="close" variant="secondary" onClick={onClose}>{_("Close")}</Button>]
                   : actions}>
            {started ? <OperationProgress volume={volume} first={started} done={done} /> : children}
        </Modal>
    );
}

/* ------------------------------------------------------------------------
 * create
 * ------------------------------------------------------------------------ */

/*
 * @volume: the Volume of the API (type, free space); @hosts: the hosts
 * that may export the block, [{host, up}]; @onStarted: the operation runs.
 */
export function CreateDialog({ volume, hosts, onClose, onStarted }) {
    const dispersed = volume.type === "disperse";
    const usable = hosts.filter(h => h.up).map(h => h.host);
    const [name, setName] = useState("");
    const [size, setSize] = useState(null);
    const [chosen, setChosen] = useState(usable.slice(0, 3));
    const [prealloc, setPrealloc] = useState("full");
    const [more, setMore] = useState(false);
    const [auth, setAuth] = useState(false);
    const [ringBuffer, setRingBuffer] = useState("");
    const [blockSize, setBlockSize] = useState("");
    const [ioTimeout, setIoTimeout] = useState("");
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [confirm, setConfirm] = useState(null);
    const [started, setStarted] = useState(null);

    const int = t => (t.trim() === "" ? undefined : Number(t));
    const bad = {
        name: !NAME_RE.test(name) && _("Letters, digits, _ and -, at most 254 characters"),
        size: !size && _("A size above zero"),
        space: size && prealloc === "full" && volume.free_bytes !== null && size > volume.free_bytes &&
            format(_("The volume has $0 free"), formatBytes(volume.free_bytes)),
        hosts: !chosen.length && _("At least one host"),
        ringBuffer: ringBuffer.trim() && !(Number.isInteger(int(ringBuffer)) && int(ringBuffer) >= 1 &&
            int(ringBuffer) <= 1024) && _("1 to 1024 MiB"),
        blockSize: blockSize.trim() && !(Number.isInteger(int(blockSize)) && int(blockSize) > 0 &&
            int(blockSize) % 512 === 0) && _("A multiple of 512"),
        ioTimeout: ioTimeout.trim() && !(Number.isInteger(int(ioTimeout)) && int(ioTimeout) >= 1 &&
            int(ioTimeout) <= 3600) && _("1 to 3600 seconds"),
    };
    const valid = !Object.values(bad).some(Boolean);
    const show = key => tried && bad[key];

    const send = async confirmed => {
        setTried(true);
        if (!valid)
            return;
        const spec = { name, size_bytes: size, hosts: chosen, ha: chosen.length, prealloc };
        if (auth)
            spec.auth = true;
        if (int(ringBuffer))
            spec.ring_buffer_mb = int(ringBuffer);
        if (int(blockSize))
            spec.block_size = int(blockSize);
        if (int(ioTimeout))
            spec.io_timeout_sec = int(ioTimeout);
        if (confirmed)
            spec.confirm = true;
        setBusy(true);
        setError(null);
        try {
            const answer = await api.createBlock(volume.name, spec);
            if (isOperation(answer)) {
                setStarted(answer);
                onStarted?.(answer);
            } else {
                onClose();     /* the block exists as asked */
            }
        } catch (e) {
            if (e.code === "confirm_required")
                setConfirm(e.message);
            else
                setError(e);
        } finally {
            setBusy(false);
        }
    };

    const toggleHost = (host, on) => setChosen(c => (on ? [...c, host] : c.filter(h => h !== host))
        .sort((a, b) => hosts.findIndex(x => x.host === a) - hosts.findIndex(x => x.host === b)));

    if (confirm) {
        return (
            <Modal variant={ModalVariant.medium} isOpen onClose={onClose} titleIconVariant="warning"
                   title={_("Confirm a thin block device")}
                   actions={[
                       <Button key="go" variant="danger" isLoading={busy} isDisabled={busy}
                               onClick={() => { setConfirm(null); send(true) }}>
                           {_("Create anyway")}
                       </Button>,
                       <Button key="back" variant="link" onClick={() => setConfirm(null)}>{_("Back")}</Button>,
                   ]}>
                <p className="gb-pre">{confirm}</p>
            </Modal>
        );
    }

    return (
        <ChangeModal title={format(_("Create a block device on $0"), volume.name)}
                     progressTitle={format(_("Creating $0"), name)}
                     volume={volume.name} started={started} onClose={onClose}
                     done={<Alert isInline variant="success" className="pf-v5-u-mt-md"
                                  title={format(_("Block device $0 is created"), name)} />}
                     actions={[
                         <Button key="create" variant="primary" isLoading={busy} isDisabled={busy}
                                 onClick={() => send(false)}>
                             {_("Create")}
                         </Button>,
                         <Button key="cancel" variant="link" onClick={onClose}>{_("Cancel")}</Button>,
                     ]}>
            <ChangeError error={error} />
            <Form isHorizontal onSubmit={e => { e.preventDefault(); send(false) }}>
                <FormGroup label={_("Name")} isRequired fieldId="gb-create-name">
                    <TextInput id="gb-create-name" value={name} onChange={(e, v) => setName(v)}
                               validated={show("name") ? "error" : "default"} />
                    {show("name") && <Helper variant="error">{bad.name}</Helper>}
                </FormGroup>
                <FormGroup label={_("Size")} isRequired fieldId="gb-create-size">
                    <SizeInput id="gb-create-size" onChange={setSize}
                               validated={show("size") || show("space") ? "error" : "default"} />
                    {show("size") && <Helper variant="error">{bad.size}</Helper>}
                    {show("space") && <Helper variant="error">{bad.space}</Helper>}
                    {!show("size") && !show("space") && volume.free_bytes !== null &&
                        <Helper>{format(_("$0 free on the volume"), formatBytes(volume.free_bytes))}</Helper>}
                </FormGroup>
                <FormGroup label={_("Hosts")} isRequired role="group" fieldId="gb-create-hosts">
                    {hosts.map(h => (
                        <Checkbox key={h.host} id={`gb-create-host-${h.host}`} isDisabled={!h.up}
                                  isChecked={chosen.includes(h.host)} onChange={(e, on) => toggleHost(h.host, on)}
                                  label={h.up ? h.host : format(_("$0 (does not answer)"), h.host)} />
                    ))}
                    {show("hosts")
                        ? <Helper variant="error">{bad.hosts}</Helper>
                        : <Helper>{format(_("Every chosen host exports the block: $0 paths (HA $0)."), chosen.length)}</Helper>}
                </FormGroup>
                <FormGroup label={_("Preallocation")} role="radiogroup" fieldId="gb-create-prealloc" isStack>
                    <Radio id="gb-create-full" name="gb-prealloc" isChecked={prealloc === "full"}
                           onChange={() => setPrealloc("full")} label={_("Full")}
                           description={_("The whole size is allocated now. Takes a while on big devices.")} />
                    <Radio id="gb-create-thin" name="gb-prealloc" isChecked={prealloc === "no"}
                           onChange={() => setPrealloc("no")} label={_("Thin")}
                           description={_("Space is allocated on write.")} />
                    {dispersed &&
                        <Helper variant={prealloc === "no" ? "warning" : "default"}>
                            {_("The volume is dispersed: block devices there need full preallocation.")}
                        </Helper>}
                </FormGroup>
                <ExpandableSection toggleText={_("More options")} isExpanded={more} className="gb-more"
                                   onToggle={(e, open) => setMore(open)}>
                    <FormGroup label={_("CHAP")} fieldId="gb-create-auth">
                        <Checkbox id="gb-create-auth" isChecked={auth} onChange={(e, on) => setAuth(on)}
                                  label={_("Initiators log in with a user name and password")} />
                    </FormGroup>
                    <FormGroup label={_("Ring buffer")} fieldId="gb-create-rb">
                        <TextInput id="gb-create-rb" value={ringBuffer} inputMode="numeric" placeholder={_("default")}
                                   onChange={(e, v) => setRingBuffer(v)}
                                   validated={show("ringBuffer") ? "error" : "default"} />
                        <Helper variant={show("ringBuffer") ? "error" : "default"}>{_("MiB, 1 to 1024")}</Helper>
                    </FormGroup>
                    <FormGroup label={_("Block size")} fieldId="gb-create-bs">
                        <TextInput id="gb-create-bs" value={blockSize} inputMode="numeric" placeholder={_("default")}
                                   onChange={(e, v) => setBlockSize(v)}
                                   validated={show("blockSize") ? "error" : "default"} />
                        <Helper variant={show("blockSize") ? "error" : "default"}>
                            {_("Bytes, a multiple of 512")}
                        </Helper>
                    </FormGroup>
                    <FormGroup label={_("I/O timeout")} fieldId="gb-create-iot">
                        <TextInput id="gb-create-iot" value={ioTimeout} inputMode="numeric" placeholder={_("default")}
                                   onChange={(e, v) => setIoTimeout(v)}
                                   validated={show("ioTimeout") ? "error" : "default"} />
                        <Helper variant={show("ioTimeout") ? "error" : "default"}>{_("Seconds, 1 to 3600")}</Helper>
                    </FormGroup>
                </ExpandableSection>
            </Form>
        </ChangeModal>
    );
}

/* ------------------------------------------------------------------------
 * resize
 * ------------------------------------------------------------------------ */

export function ResizeDialog({ volume, block, onClose, onStarted }) {
    const [size, setSize] = useState(block.size_bytes);
    const [understood, setUnderstood] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [started, setStarted] = useState(null);

    const shrink = size !== null && size < block.size_bytes;
    const same = size === block.size_bytes;
    const ready = size !== null && !same && (!shrink || understood);

    const send = async () => {
        if (!ready)
            return;
        setBusy(true);
        setError(null);
        try {
            const answer = await api.changeBlock(volume, block.name, shrink ? { size_bytes: size, force: true }
                : { size_bytes: size });
            setStarted(answer);
            onStarted?.(answer);
        } catch (e) {
            setError(e);
        } finally {
            setBusy(false);
        }
    };

    const rescan = (
        <>
            <Alert isInline variant="success" className="pf-v5-u-mt-md"
                   title={format(_("$0 has $1 now"), block.name, formatBytes(size))}>
                {_("The initiators see the new size after a rescan, on each of them:")}
            </Alert>
            <CodeBlock className="pf-v5-u-mt-sm">
                <CodeBlockCode>{"iscsiadm -m session --rescan\nmultipathd resize map <map>"}</CodeBlockCode>
            </CodeBlock>
        </>
    );

    return (
        <ChangeModal title={format(_("Resize $0"), block.name)} progressTitle={format(_("Resizing $0"), block.name)}
                     volume={volume} started={started} onClose={onClose} done={rescan}
                     actions={[
                         <Button key="resize" variant={shrink ? "danger" : "primary"} isLoading={busy}
                                 isDisabled={busy || !ready} onClick={send}>
                             {shrink ? _("Shrink") : _("Resize")}
                         </Button>,
                         <Button key="cancel" variant="link" onClick={onClose}>{_("Cancel")}</Button>,
                     ]}>
            <ChangeError error={error} />
            <Form isHorizontal onSubmit={e => { e.preventDefault(); send() }}>
                <FormGroup label={_("Current size")} fieldId="gb-resize-now">
                    <TextInput id="gb-resize-now" readOnlyVariant="plain" value={formatBytes(block.size_bytes)} />
                </FormGroup>
                <FormGroup label={_("New size")} isRequired fieldId="gb-resize-size">
                    <SizeInput id="gb-resize-size" initial={block.size_bytes} onChange={setSize}
                               validated={size === null ? "error" : "default"} />
                    {size === null && <Helper variant="error">{_("A size above zero")}</Helper>}
                    {same && <Helper>{_("That is the current size")}</Helper>}
                </FormGroup>
            </Form>
            {shrink &&
                <Alert isInline variant="danger" className="pf-v5-u-mt-md"
                       title={format(_("Shrinking cuts off $0 at the end of the device"),
                                     formatBytes(block.size_bytes - size))}>
                    <p>{_("Whatever the initiators keep there is lost: shrink the file system or volume on it first.")}</p>
                    <Checkbox id="gb-resize-understood" className="pf-v5-u-mt-sm" isChecked={understood}
                              onChange={(e, on) => setUnderstood(on)}
                              label={_("I understand that this data is lost")} />
                </Alert>}
        </ChangeModal>
    );
}

/* ------------------------------------------------------------------------
 * delete
 * ------------------------------------------------------------------------ */

/*
 * @initiators: logged in to the block now; @deadHosts: its hosts that do
 * not answer (delete needs force then).
 */
export function DeleteDialog({ volume, block, initiators, deadHosts, onClose, onStarted }) {
    const [typed, setTyped] = useState("");
    const [unlink, setUnlink] = useState(true);
    const [force, setForce] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(null);
    const [started, setStarted] = useState(null);
    const [gone, setGone] = useState(false);

    const ready = typed === block.name && (!deadHosts.length || force);

    const send = async () => {
        if (!ready)
            return;
        setBusy(true);
        setError(null);
        try {
            const answer = await api.deleteBlock(volume, block.name, { unlinkStorage: unlink, force });
            if (isOperation(answer)) {
                setStarted(answer);
                onStarted?.(answer);
            } else {
                setGone(true);
            }
        } catch (e) {
            setError(e);
        } finally {
            setBusy(false);
        }
    };

    if (gone) {
        return (
            <Modal variant={ModalVariant.small} isOpen onClose={onClose} title={format(_("Delete $0"), block.name)}
                   actions={[<Button key="close" onClick={onClose}>{_("Close")}</Button>]}>
                {_("The block device does not exist any more.")}
            </Modal>
        );
    }

    return (
        <ChangeModal title={format(_("Delete $0"), block.name)} titleIconVariant="danger"
                     progressTitle={format(_("Deleting $0"), block.name)}
                     volume={volume} started={started} onClose={onClose}
                     done={<Alert isInline variant="success" className="pf-v5-u-mt-md"
                                  title={format(_("Block device $0 is deleted"), block.name)} />}
                     actions={[
                         <Button key="delete" variant="danger" isLoading={busy} isDisabled={busy || !ready}
                                 onClick={send}>
                             {_("Delete")}
                         </Button>,
                         <Button key="cancel" variant="link" onClick={onClose}>{_("Cancel")}</Button>,
                     ]}>
            <ChangeError error={error} />
            {initiators.length > 0 &&
                <Alert isInline variant="warning" className="pf-v5-u-mb-md"
                       title={format(_("Initiators logged in to $0 lose the device"), block.name)}>
                    <span className="gb-mono">{initiators.map(i => <div key={i}>{i}</div>)}</span>
                </Alert>}
            <Form onSubmit={e => { e.preventDefault(); send() }}>
                <p>{format(_("The targets of $0 are removed on all its hosts."), block.name)}</p>
                <Checkbox id="gb-delete-unlink" isChecked={unlink} onChange={(e, on) => setUnlink(on)}
                          label={_("Remove the backing file too")}
                          description={unlink
                              ? format(_("All data of $0 ($1) is lost."), block.name, formatBytes(block.size_bytes))
                              : _("The file stays in /block-store of the volume and can be used for a new block device.")} />
                {deadHosts.length > 0 &&
                    <Checkbox id="gb-delete-force" isChecked={force} onChange={(e, on) => setForce(on)}
                              label={format(_("Delete although $0 do not answer"), deadHosts.join(", "))}
                              description={_("Their target of this block is not removed: failures there are ignored.")} />}
                <FormGroup label={format(_("Type $0 to confirm"), block.name)} fieldId="gb-delete-name">
                    <TextInput id="gb-delete-name" value={typed} onChange={(e, v) => setTyped(v)} autoComplete="off" />
                </FormGroup>
            </Form>
        </ChangeModal>
    );
}
