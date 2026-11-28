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
# Package upgrade test: the packages of the last two releases are upgraded
# to the packages of this tree in systemd containers (Rocky 9 RPM, Debian 12
# deb), and check-upgrade.sh checks that gluster-block-target and
# tcmu-runner are not restarted, LIO is not changed and gluster-blockd runs
# the new version. Everything runs in containers (docker or podman,
# privileged for systemd); nothing is installed on this machine.
#
#   tests/upgrade/packages.sh
#
#   GB_UPGRADE_TARGETS="el9 deb12"   distributions
#   GB_UPGRADE_FROM="v0.5.27 v0.5.33"  releases [the last two vX.Y.Z tags]
#   GB_UPGRADE_OUT=dir               packages and logs [build/upgrade]
#
# The packages of a release are built once from its tag and kept in
# $GB_UPGRADE_OUT/pkgs (CI caches them); those of this tree every run.

set -eu

TOP=$(cd "$(dirname "$0")/../.." && pwd)
ENGINE=${ENGINE:-$(command -v docker || command -v podman || true)}
OUT=${GB_UPGRADE_OUT:-$TOP/build/upgrade}
TARGETS=${GB_UPGRADE_TARGETS:-el9 deb12}
# the last two releases before this tree (a tag on HEAD is this tree)
FROM=${GB_UPGRADE_FROM:-$(git -C "$TOP" tag --list 'v*' --no-contains HEAD |
                          grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' |
                          sort -V | tail -2 | xargs)}

[ -n "$ENGINE" ] || { echo "packages.sh: docker or podman needed" >&2; exit 77; }
[ -n "$FROM" ] || { echo "packages.sh: no release tag (git fetch --tags)" >&2; exit 1; }
mkdir -p "$OUT/pkgs"

log() { echo "### $*"; }

image() { # tag dockerfile
	"$ENGINE" build -q -t "$1" -f "$TOP/$2" "$TOP" >/dev/null
}

# the packages of a release tag, or of this tree (HEAD with its changes)
build_pkgs() { # target ref
	local target=$1 ref=$2 dir=$OUT/pkgs/$1/$2 img script
	if [ "$ref" != HEAD ] && ls "$dir"/gluster-block[_-][0-9]* >/dev/null 2>&1; then
		return 0
	fi
	log "$target packages of $ref"
	rm -rf "$dir" && mkdir -p "$dir"
	# /src belongs to another uid; git 2.39 (Debian 12) does not pass -c
	# safe.directory to the upload-pack of a local clone, so set it globally
	# (the container is thrown away)
	script='set -e
		git config --global --add safe.directory "*"
		git clone -q /src /tmp/w
		cd /tmp/w
		if [ "$REF" = HEAD ]; then
			(cd /src && git -c safe.directory="*" ls-files -co --exclude-standard -z) |
				(cd /src && xargs -0 cp --parents -t /tmp/w)
		else
			git -c advice.detachedHead=false checkout -q "$REF"
		fi'
	case $target in
	el9)
		img=gb-upgrade-el9
		script="$script
		extras/make_rpms.sh > /out/build.log 2>&1
		cp build/rpmbuild/RPMS/*/gluster-block-[0-9]*.rpm /out/"
		;;
	deb12)
		img=gb-upgrade-deb12-build
		script="$script
		extras/make_debs.sh > /out/build.log 2>&1
		cp build/debs/gluster-block_*.deb /out/"
		;;
	esac
	"$ENGINE" run --rm -e REF="$ref" -v "$TOP:/src:ro" -v "$dir:/out" --entrypoint sh "$img" \
		-c "$script" || { echo "build of $ref failed, see $dir/build.log" >&2; return 1; }
}

pkg() { # target ref
	ls "$OUT/pkgs/$1/$2"/gluster-block[_-][0-9]* | head -1
}

rc=0
for target in $TARGETS; do
	log "$target images"
	case $target in
	el9)
		image gluster-block-functional tests/functional/Dockerfile
		image gb-upgrade-el9 tests/upgrade/Dockerfile.el9
		sys=gb-upgrade-el9 type=rpm ;;
	deb12)
		image gb-upgrade-deb12-build tests/upgrade/Dockerfile.deb12-build
		image gb-upgrade-deb12 tests/upgrade/Dockerfile.deb12
		sys=gb-upgrade-deb12 type=deb ;;
	*)
		echo "packages.sh: unknown target $target" >&2; exit 1 ;;
	esac

	build_pkgs "$target" HEAD
	for tag in $FROM; do
		build_pkgs "$target" "$tag"
		name=gb-upgrade-$target-$tag
		log "$target: $tag -> this tree"
		"$ENGINE" rm -f "$name" >/dev/null 2>&1 || :
		"$ENGINE" run -d --privileged --name "$name" -v "$OUT/pkgs:/pkgs:ro" "$sys" >/dev/null
		old=$(pkg "$target" "$tag") new=$(pkg "$target" HEAD)
		if "$ENGINE" exec "$name" check-upgrade.sh "$type" "/pkgs/${old#"$OUT"/pkgs/}" \
			"/pkgs/${new#"$OUT"/pkgs/}" 2>&1 | tee "$OUT/$target-$tag.log"; then
			:
		fi
		grep -q "^### upgrade ok" "$OUT/$target-$tag.log" || rc=1
		"$ENGINE" exec "$name" sh -c 'cat /var/log/gluster-block/*.log' > "$OUT/$target-$tag.logs" 2>&1 || :
		"$ENGINE" rm -f "$name" >/dev/null
	done
done

[ $rc -eq 0 ] && log "package upgrades ok" || log "package upgrades FAILED"
exit $rc
