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
# Entry point in the test container (see run.sh): set the cluster up, run
# the tests, keep the logs in $GB_TEST_OUT.

. /src/tests/functional/setup.sh

rm -f "$GB_TEST_OUT"/sanitizer.* "$GB_TEST_OUT"/fuzz-failures.txt
setup_all

rc=0
tests=("$@")
[ ${#tests[@]} -eq 0 ] && tests=(/src/tests/functional/test_*.py)
for t in "${tests[@]}"; do
	[ -e "$t" ] || t=/src/tests/functional/$t
	log "$(basename "$t")"
	python3 -I "$t" -v || rc=1
done

# stop gluster-block-apid: LeakSanitizer reports at exit
if pkill -TERM -f '^gluster-block-apid'; then
	for i in $(seq 1 20); do pgrep -f '^gluster-block-apid' >/dev/null || break; sleep 0.5; done
fi
if ls "$GB_TEST_OUT"/sanitizer.* >/dev/null 2>&1; then
	log "sanitizer reports:"
	cat "$GB_TEST_OUT"/sanitizer.*
	rc=1
fi

cp /var/log/gluster-block/*.log "$GB_TEST_OUT/" 2>/dev/null
for n in $(seq 2 "$GB_TEST_HOSTS"); do
	for f in /tmp/log$n/*.log; do
		[ -e "$f" ] && cp "$f" "$GB_TEST_OUT/host$n-$(basename "$f")"
	done
done

# the container runs as root, the logs and fixtures are for the user that
# started it (and the artifact upload of CI)
chmod -R a+rX "$GB_TEST_OUT"

if [ -n "${GB_TEST_SHELL:-}" ]; then
	log "shell in the test cluster, exit to stop it"
	bash -i
fi

[ $rc -eq 0 ] && log "functional tests passed" || log "functional tests FAILED"
exit $rc
