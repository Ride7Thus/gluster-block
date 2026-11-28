#!/bin/sh
#
# Copyright (c) 2026 gluster-block contributors
# This file is part of gluster-block.
#
# This file is licensed to you under your choice of the GNU Lesser
# General Public License, version 3 or any later version (LGPLv3 or
# later), or the GNU General Public License, version 2 (GPLv2), in all
# cases as published by the Free Software Foundation.
#
# Run the functional tests in a privileged container (docker or podman):
# a gluster volume, several gluster-blockd "hosts" in network namespaces,
# no LIO (see setup.sh).
#
#   tests/functional/run.sh [test ...]    default: all tests/functional/test_*.py
#
#   GB_TEST_OUT=dir   keep logs and the recorded JSON fixtures in dir
#                     (default build/functional)
#   GB_TEST_SHELL=1   open a shell in the cluster after the tests
#   GB_TEST_SANITIZE=1  gluster-block-apid with ASan and UBSan (CI does)
#   GB_FUZZ_SEC=60, GB_FUZZ_SEED=<n>  length and seed of test_fuzz.py
#   GB_TEST_OLD="v0.5.33 v0.5.27"  a host per tag with that gluster-blockd
#                     (mixed cluster, test_mixed.py; built once into
#                     $GB_TEST_OUT/old); GB_TEST_OLD= for none

set -e

TOP=$(cd "$(dirname "$0")/../.." && pwd)
# docker first: rootless podman can not set the trusted.* xattrs of the
# bricks even privileged (GitHub runners have both)
ENGINE=${ENGINE:-$(command -v docker || command -v podman)}
IMAGE=${GB_TEST_IMAGE:-gluster-block-functional}
OUT=${GB_TEST_OUT:-$TOP/build/functional}

[ -n "$ENGINE" ] || { echo "run.sh: neither podman nor docker found" >&2; exit 1; }

"$ENGINE" build -q -t "$IMAGE" -f "$TOP/tests/functional/Dockerfile" "$TOP" >/dev/null

mkdir -p "$OUT"
TTY=
[ -n "${GB_TEST_SHELL:-}" ] && TTY=-it

exec "$ENGINE" run --rm $TTY --privileged --hostname gbtest \
	-e GB_TEST_HOSTS="${GB_TEST_HOSTS:-3}" -e GB_TEST_SHELL="${GB_TEST_SHELL:-}" \
	-e GB_TEST_SANITIZE="${GB_TEST_SANITIZE:-}" -e GB_FUZZ_SEC="${GB_FUZZ_SEC:-60}" \
	-e GB_TEST_OLD="${GB_TEST_OLD-v0.5.33 v0.5.27}" \
	${GB_FUZZ_SEED:+-e GB_FUZZ_SEED="$GB_FUZZ_SEED"} \
	-e GB_TEST_OUT=/out \
	-v "$TOP":/src:ro -v "$OUT":/out \
	"$IMAGE" /src/tests/functional/inside.sh "$@"
