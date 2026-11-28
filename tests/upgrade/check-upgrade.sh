#!/bin/bash
#
# Copyright (c) 2026 gluster-block contributors
# This file is part of gluster-block.
#
# This file is licensed to you under your choice of the GNU Lesser
# General Public License, version 3 or any later version (LGPLv3 or
# later), or the GNU General Public License, version 2 (GPLv2), in all
# cases as published by the Free Software Foundation.
#
# Inside a systemd container of packages.sh: install the package of an
# older release, start what a gluster node runs, upgrade to the package of
# this tree as dnf or dpkg would, then check what the upgrade promises
# (cockpit/PLAN.md section 10, README "Upgrades"):
#
#   - gluster-block-target and tcmu-runner are not restarted or stopped
#     (same InvocationID), no 'targetctl clear' or 'restore';
#   - no targetcli call that changes LIO, saveconfig.json unchanged;
#   - gluster-blockd is restarted and runs the new version;
#   - upgrade_activities.sh does not run.
#
# Last, a restart of gluster-block-target on purpose must be seen: the
# checks are not blind.
#
#   check-upgrade.sh rpm|deb <old package> <new package>

set -u

TYPE=$1 OLD=$2 NEW=$3
LOG=/var/log/gluster-block
FAILED=0

say() { echo "### $*"; }
fail() { echo "FAIL: $*"; FAILED=1; }
ok() { echo "ok: $*"; }

inv() { systemctl show -p InvocationID --value "$1"; }
mainpid() { systemctl show -p MainPID --value "$1"; }
lines() { [ -f "$1" ] && wc -l < "$1" || echo 0; }
lio_changes() { grep -c '"kind": "change"' "$LOG/targetcli-calls.log" 2>/dev/null || echo 0; }

wait_active() { # unit
	local i
	for i in $(seq 1 60); do
		systemctl is-active --quiet "$1" && return 0
		sleep 1
	done
	systemctl status "$1" --no-pager | tail -20
	return 1
}

install_pkg() { # file
	case $TYPE in
	rpm) rpm -Uvh --nodeps "$1" ;;
	deb) dpkg -i --force-depends "$1" ;;
	esac
}

version() {
	case $TYPE in
	rpm) rpm -q --qf '%{VERSION}' gluster-block ;;
	deb) dpkg-query -W -f '${Version}' gluster-block ;;
	esac
}

for i in $(seq 1 60); do
	[ "$(systemctl is-system-running 2>/dev/null)" != starting ] && break
	sleep 1
done
mkdir -p "$LOG" /etc/target
echo '{"storage_objects": [], "targets": []}' > /etc/target/saveconfig.json

say "install $(basename "$OLD")"
install_pkg "$OLD" > "$LOG/install-old.log" 2>&1 || { cat "$LOG/install-old.log"; exit 1; }
systemctl daemon-reload
systemctl enable --now gluster-block-target gluster-blockd >/dev/null 2>&1
for u in glusterd tcmu-runner gluster-block-target gluster-blockd; do
	wait_active $u || { echo "FAIL: $u of the old release does not run"; exit 1; }
done
say "running $(version): $(systemctl is-active gluster-block-target gluster-blockd tcmu-runner | xargs)"
sleep 3

TARGET=$(inv gluster-block-target)
TCMU=$(inv tcmu-runner)
TCMU_PID=$(mainpid tcmu-runner)
BLOCKD=$(mainpid gluster-blockd)
CTL=$(lines "$LOG/targetctl-calls.log")
LIO=$(lio_changes)
SAVE=$(md5sum < /etc/target/saveconfig.json)

say "upgrade to $(basename "$NEW")"
install_pkg "$NEW" > "$LOG/install-new.log" 2>&1 || { cat "$LOG/install-new.log"; exit 1; }
for i in $(seq 1 30); do
	[ "$(mainpid gluster-blockd)" != "$BLOCKD" ] && systemctl is-active --quiet gluster-blockd && break
	sleep 1
done
sleep 3
say "now $(version)"

[ "$(inv gluster-block-target)" = "$TARGET" ] && ok "gluster-block-target not restarted" ||
	fail "gluster-block-target was restarted (its stop runs 'targetctl clear')"
systemctl is-active --quiet gluster-block-target && ok "gluster-block-target active" ||
	fail "gluster-block-target is $(systemctl is-active gluster-block-target)"
[ "$(inv tcmu-runner)" = "$TCMU" ] && [ "$(mainpid tcmu-runner)" = "$TCMU_PID" ] &&
	ok "tcmu-runner not restarted" || fail "tcmu-runner was restarted"
[ "$(lines "$LOG/targetctl-calls.log")" = "$CTL" ] && ok "no targetctl call" ||
	fail "targetctl was called: $(tail -n +$((CTL + 1)) "$LOG/targetctl-calls.log" | xargs)"
[ "$(lio_changes)" = "$LIO" ] && ok "no targetcli call that changes LIO" ||
	fail "targetcli changed LIO: $(grep '"kind": "change"' "$LOG/targetcli-calls.log" | tail -n +$((LIO + 1)))"
[ "$(md5sum < /etc/target/saveconfig.json)" = "$SAVE" ] && ok "saveconfig.json unchanged" ||
	fail "/etc/target/saveconfig.json changed"
[ "$(mainpid gluster-blockd)" != "$BLOCKD" ] && systemctl is-active --quiet gluster-blockd &&
	ok "gluster-blockd restarted" || fail "gluster-blockd was not restarted on the new version"
[ ! -e "$LOG/gluster-block-upgrade-activities.log" ] && ok "upgrade_activities.sh did not run" ||
	fail "upgrade_activities.sh ran: $(tail -3 "$LOG/gluster-block-upgrade-activities.log")"
if [ "$TYPE" = rpm ]; then
	[ ! -e /run/systemd/system/gluster-block-target.service.d/50-upgrade.conf ] &&
		ok "upgrade guard removed" || fail "the RefuseManualStop guard of %pre stayed"
	systemctl show -p Markers --value gluster-block-target | grep -q needs-restart &&
		fail "gluster-block-target is marked needs-restart" || ok "no restart pending"
fi

# the checks see a restart: they are not blind
systemctl restart gluster-block-target
if [ "$(inv gluster-block-target)" != "$TARGET" ] && grep -q clear "$LOG/targetctl-calls.log"; then
	ok "self-check: a restart of gluster-block-target is seen"
else
	fail "self-check: a restart of gluster-block-target is not seen"
fi

[ $FAILED -eq 0 ] && say "upgrade ok" || say "upgrade FAILED"
exit $FAILED
