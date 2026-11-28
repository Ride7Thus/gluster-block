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
# Test cluster in one privileged container, without LIO (run by run.sh):
#
# - builds and installs the tree in /src (copied to /build),
# - glusterd with volumes "rv" (replica 3), "dv" (disperse 3, redundancy 1)
#   and "plain" (no blocks), all bricks in the container,
# - host 1 is the container itself, hosts 2..N are network namespaces with
#   their own /run, configfs (tmpfs) and gluster-blockd,
# - targetcli is tests/functional/targetcli-stub.py, tcmu-runner a sleep,
# - gluster-block-apid on its unix socket when it was built.
#
# Sourced by the tests, exports HOSTS (comma separated), HOST1..HOSTN and,
# with GB_TEST_OLD, OLD_HOSTS ("<tag>=<addr> ...").
#
#   GB_TEST_HOSTS   number of hosts (default 3)
#   GB_TEST_SRC     source tree (default /src)
#   GB_TEST_OLD     tags of older releases, one more host each with that
#                   gluster-blockd (mixed cluster, test_mixed.py), e.g.
#                   "v0.5.33 v0.5.27"; built once into $GB_TEST_OUT/old

set -u

GB_TEST_HOSTS=${GB_TEST_HOSTS:-3}
GB_TEST_SRC=${GB_TEST_SRC:-/src}
OUT=${GB_TEST_OUT:-/tmp/gbtest}
FT=$GB_TEST_SRC/tests/functional
mkdir -p "$OUT"

log() { echo "### $*"; }
die() { echo "SETUP FAILED: $*" >&2; exit 1; }

build() {
	log "build"
	git config --global --add safe.directory '*'
	rm -rf /build && mkdir -p /build
	(cd "$GB_TEST_SRC" && git ls-files -co --exclude-standard) > /tmp/files
	rsync -a --files-from=/tmp/files "$GB_TEST_SRC"/ /build/
	cp -a "$GB_TEST_SRC"/.git /build/.git
	cd /build || die "no /build"
	./autogen.sh > "$OUT/autogen.log" 2>&1 || die "autogen, see $OUT/autogen.log"
	./configure --prefix=/usr --localstatedir=/var --sysconfdir=/etc \
		CFLAGS="-O2 -g -Wall -Werror -Wno-unused-but-set-variable" \
		> "$OUT/configure.log" 2>&1 || die "configure, see $OUT/configure.log"
	make -j"$(nproc)" > "$OUT/make.log" 2>&1 || { grep -E "error|warning" "$OUT/make.log"; die "make"; }
	make install > "$OUT/install.log" 2>&1 || die "make install"
	if [ -n "${GB_TEST_SANITIZE:-}" ] && [ -d api ]; then
		# gluster-block-apid with AddressSanitizer and UndefinedBehaviorSanitizer:
		# the part that parses what clients send
		log "gluster-block-apid with ASan and UBSan"
		SAN="-O1 -g -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=undefined"
		make -C api clean > /dev/null 2>&1
		make -C api CFLAGS="$SAN -Wall -Werror -Wno-unused-but-set-variable" \
			LDFLAGS="-fsanitize=address,undefined" > "$OUT/make-san.log" 2>&1 ||
			{ grep -E "error|warning" "$OUT/make-san.log"; die "sanitizer build"; }
		install -m 0755 api/gluster-block-apid /usr/sbin/gluster-block-apid
	fi
	cd / || exit 1
}

# reports of the sanitizers go to $OUT/sanitizer.<pid>
export ASAN_OPTIONS="log_path=$OUT/sanitizer:detect_leaks=1:abort_on_error=0:print_summary=1"
export UBSAN_OPTIONS="log_path=$OUT/sanitizer:print_stacktrace=1:halt_on_error=1"
export LSAN_OPTIONS="suppressions=$FT/lsan.supp:print_suppressions=0"

stubs() {
	install -m 0755 "$FT/targetcli-stub.py" /usr/bin/targetcli
	# gluster-blockd asks 'tcmu-runner --version' and looks for a process
	# named tcmu-runner (pgrep -x): a script answers, a copy of sleep runs
	printf '#!/bin/sh\necho "tcmu-runner 1.6.2"\n' > /usr/bin/tcmu-runner
	chmod 0755 /usr/bin/tcmu-runner
	mkdir -p /opt/gbtest/bin
	cp /usr/bin/sleep /opt/gbtest/bin/tcmu-runner
	pgrep -x tcmu-runner >/dev/null || /opt/gbtest/bin/tcmu-runner infinity &
	# where tcmu-runner would write its metrics; test_api.py writes the file
	# (and lio.prom next to it), all hosts share /etc and $OUT
	mkdir -p /etc/tcmu "$OUT/metrics"
	printf 'metrics_file = "%s/metrics/tcmu_runner.prom"\n' "$OUT" > /etc/tcmu/tcmu.conf
}

gluster_up() {
	log "glusterd and volumes"
	IP=$(hostname -i | awk '{print $1}')
	rpcbind -w 2>/dev/null || rpcbind
	glusterd || die "glusterd"
	for i in $(seq 1 30); do gluster --mode=script peer status >/dev/null 2>&1 && break; sleep 1; done
	rm -rf /bricks && mkdir -p /bricks
	gluster --mode=script volume create rv replica 3 \
		$IP:/bricks/r1 $IP:/bricks/r2 $IP:/bricks/r3 force >/dev/null || die "create rv"
	gluster --mode=script volume create dv disperse 3 redundancy 1 \
		$IP:/bricks/d1 $IP:/bricks/d2 $IP:/bricks/d3 force >/dev/null || die "create dv"
	gluster --mode=script volume create plain $IP:/bricks/p1 force >/dev/null || die "create plain"
	# the volumes of the upgrade test (test_upgrade.py), one per release
	for u in uv1 uv2; do
		gluster --mode=script volume create $u replica 3 \
			$IP:/bricks/$u-1 $IP:/bricks/$u-2 $IP:/bricks/$u-3 force >/dev/null || die "create $u"
	done
	for v in rv dv plain uv1 uv2; do gluster --mode=script volume start $v >/dev/null || die "start $v"; done
	sleep 3
}

config() {
	mkdir -p /etc/sysconfig /var/log/gluster-block /var/run/gluster-block
	cat > /etc/sysconfig/gluster-blockd <<-EOF
	GB_BHV_VOLSERVER="$IP"
	GB_LOG_LEVEL=DEBUG
	GB_MAINT_IO_IDLE_SEC=1
	GB_MAINT_IO_WAIT_SEC=10
	EOF
}

# host 1: the container, configfs is a tmpfs
host1() {
	mkdir -p /tmp/cfg1 && mount -t tmpfs tmpfs /tmp/cfg1
	mount --bind /tmp/cfg1 /sys/kernel/config
	mkdir -p /sys/kernel/config/target/core /sys/kernel/config/target/iscsi
	host1_blockd
}

# the gluster-blockd processes of host 1: those in the network namespace of pid 1
host1_blockd_pids() {
	local p
	for p in $(pgrep -x gluster-blockd); do
		[ "$(readlink /proc/$p/ns/net)" = "$(readlink /proc/1/ns/net)" ] && echo $p
	done
}

# stop gluster-blockd of host 1 and wait until it is gone (its lock file)
host1_blockd_stop() {
	local i
	host1_blockd_pids | xargs -r kill
	for i in $(seq 1 40); do
		[ -z "$(host1_blockd_pids)" ] && return 0
		sleep 0.5
	done
	die "gluster-blockd of host 1 does not stop"
}

# gluster-blockd of host 1, also to start it again after a test stopped it
host1_blockd() {
	mkdir -p "$OUT/metrics"
	GB_METRICS_FILE="$OUT/metrics/host1.prom" GB_METRICS_INTERVAL=2 GB_METRICS_META_INTERVAL=5 \
		gluster-blockd --log-level DEBUG >> "$OUT/blockd-1.out" 2>&1 &
	wait_port "" 24010 || die "gluster-blockd of host 1"
	for i in $(seq 1 20); do [ -S /var/run/gluster-blockd.socket ] && break; sleep 1; done
}

wait_port() { # netns port
	local i
	for i in $(seq 1 30); do
		if [ -n "$1" ]; then
			ip netns exec "$1" ss -ltn 2>/dev/null | grep -q ":$2 " && return 0
		else
			ss -ltn | grep -q ":$2 " && return 0
		fi
		sleep 1
	done
	return 1
}

# host N: a network namespace with its own /run, configfs and logs
hostn() {
	local n=$1 ns=gbh$1 net=10.$((90 + $1)).0
	ip netns add $ns
	ip link add ${ns}a type veth peer name ${ns}b
	ip link set ${ns}b netns $ns
	ip addr add $net.1/24 dev ${ns}a && ip link set ${ns}a up
	ip netns exec $ns ip addr add $net.2/24 dev ${ns}b
	ip netns exec $ns ip link set ${ns}b up
	ip netns exec $ns ip link set lo up
	ip netns exec $ns ip route add default via $net.1
	# its /run and its configfs (LIO) outlive a restart of its gluster-blockd
	mkdir -p /tmp/log$n /tmp/run$n/root /tmp/cfg$n/target/core /tmp/cfg$n/target/iscsi
	echo $net.2
}

hostn_start() { # n [gluster-blockd binary]
	local n=$1 ns=gbh$1 bin=${2:-gluster-blockd} old=
	# a build of an older release keeps its socket, lock and logs under its
	# prefix, shared by the hosts that run it: each host gets its own
	case "$bin" in
	"$OUT"/old/*/sbin/gluster-blockd) old=${bin%/sbin/gluster-blockd} ;;
	esac
	# 'ip netns exec' mounts a new /sys, mount the configfs of the host on it;
	# started from a subshell, it is not a job of the test shell
	(ip netns exec $ns unshare -m sh -c "
		mount --bind /tmp/run$n/root /run && mkdir -p /run/gluster-block
		mount --bind /tmp/log$n /var/log/gluster-block
		mount --bind /tmp/cfg$n /sys/kernel/config
		mount --bind /run /var/run 2>/dev/null
		if [ -n '$old' ]; then
			mount --bind /run '$old/var/run'
			mount --bind /tmp/log$n '$old/var/log/gluster-block'
		fi
		# rpcbind of this host stays over a restart of gluster-blockd
		ss -ltn | grep -q ':111 ' || rpcbind -w 2>/dev/null || rpcbind
		echo \$\$ > /tmp/run$n/pid
		export GB_METRICS_FILE=$OUT/metrics/host$n.prom GB_METRICS_INTERVAL=2 GB_METRICS_META_INTERVAL=5
		# glusterd runs on host 1 only: the volumes are reached there
		export GB_BHV_VOLSERVER=$IP
		exec $bin --log-level DEBUG" >> "$OUT/blockd-$n.out" 2>&1 &)
	wait_port $ns 24010 || die "gluster-blockd of host $n"
}

# the gluster-blockd processes of host N (N > 1): those of its network namespace
hostn_blockd_pids() {
	local p
	for p in $(ip netns pids gbh$1); do
		[ "$(cat /proc/$p/comm 2>/dev/null)" = gluster-blockd ] && echo $p
	done
}

# stop gluster-blockd of host N as systemd does (SIGTERM), its LIO and
# tcmu-runner stay; wait until it is gone
hostn_blockd_stop() {
	local i
	hostn_blockd_pids "$1" | xargs -r kill
	for i in $(seq 1 40); do
		[ -z "$(hostn_blockd_pids "$1")" ] && return 0
		sleep 0.5
	done
	die "gluster-blockd of host $1 does not stop"
}

# run a command on host N in its namespaces (its configfs, its /run): on_host
# needs the pid of a process there, the pid file is written at each start
hostn_cli() { # n binary args...
	local n=$1; shift
	nsenter -t "$(cat /tmp/run$n/pid)" -m -n "$@"
}

# gluster-blockd of an older release, built once from its tag into
# $OUT/old/<tag> (CI caches it): the daemon, its cli and its capabilities,
# no install (that would write /etc of the cluster)
build_old() { # tag
	local tag=$1 dir=$OUT/old/$1 src=/tmp/old-$1
	[ -x "$dir/sbin/gluster-blockd" ] && [ -x "$dir/sbin/gluster-block" ] && return 0
	log "gluster-block $tag"
	rm -rf "$src" && mkdir -p "$src"
	git -c safe.directory='*' -C "$GB_TEST_SRC" archive "$tag" | tar -x -C "$src" ||
		die "no tag $tag (fetch the tags: git fetch --tags)"
	(cd "$src" && ./autogen.sh && ./configure --prefix="$dir" --localstatedir="$dir/var" &&
		make -j"$(nproc)") > "$OUT/old-$tag.log" 2>&1 || die "build of $tag, see $OUT/old-$tag.log"
	install -D -m 0755 "$src/daemon/gluster-blockd" "$dir/sbin/gluster-blockd"
	install -D -m 0755 "$src/cli/gluster-block" "$dir/sbin/gluster-block"
	install -D -m 0644 "$src/utils/gluster-block-caps.info" \
		"$dir/var/lib/gluster-block/gluster-block-caps.info"
	mkdir -p "$dir/var/run" "$dir/var/log/gluster-block"
}

# three hosts N..N+2 that all run gluster-blockd of release TAG, for the
# upgrade test; prints "<n> <addr>" per host
upgrade_cluster() { # tag n
	local tag=$1 n=$2 i h
	build_old "$tag" >&2
	for i in 0 1 2; do
		h=$(hostn $((n + i)))
		hostn_start $((n + i)) "$OUT/old/$tag/sbin/gluster-blockd" >&2
		echo "$((n + i)) $h"
	done
}

# hosts with older gluster-blockd, not in HOSTS: OLD_HOSTS="tag=addr ..."
old_hosts() {
	local n=$GB_TEST_HOSTS tag h
	OLD_HOSTS=
	for tag in $GB_TEST_OLD; do
		build_old "$tag"
		n=$((n + 1))
		h=$(hostn "$n")
		hostn_start "$n" "$OUT/old/$tag/sbin/gluster-blockd"
		OLD_HOSTS="$OLD_HOSTS $tag=$h"
	done
	export OLD_HOSTS
	log "older hosts:$OLD_HOSTS"
}

# stop or start gluster-blockd of host N (N > 1), for down host tests
host_down() { ip netns pids gbh$1 | xargs -r kill -9; sleep 1; }
host_up() { hostn_start "$1"; }

# run a command in the mount namespace of host N (its configfs)
on_host() { # n cmd...
	local n=$1; shift
	if [ "$n" = 1 ]; then "$@"; return; fi
	nsenter -t "$(cat /tmp/run$n/pid)" -m -n "$@"
}

apid_up() {
	if [ -x /usr/sbin/gluster-block-apid ]; then
		log "gluster-block-apid"
		gluster-block-apid --log-level DEBUG > "$OUT/apid.out" 2>&1 &
		for i in $(seq 1 20); do [ -S /run/gluster-block/api.sock ] && return 0; sleep 1; done
		die "gluster-block-apid does not listen"
	fi
}

setup_all() {
	build
	stubs
	gluster_up
	config
	host1
	HOSTS=$IP
	HOST1=$IP
	export HOST1
	for n in $(seq 2 "$GB_TEST_HOSTS"); do
		h=$(hostn "$n")
		eval "HOST$n=$h"
		export "HOST$n"
		HOSTS="$HOSTS,$h"
		hostn_start "$n"
	done
	export HOSTS IP
	[ -n "${GB_TEST_OLD:-}" ] && old_hosts
	apid_up
	log "hosts: $HOSTS"
}
