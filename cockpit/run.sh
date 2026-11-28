#!/bin/sh
#
# Copyright (c) 2026 gluster-block contributors
# This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
#
# Run a command of the Cockpit plugin in a node container: nothing is
# installed on the machine. node_modules lives in a docker volume, npm ci
# runs again when package-lock.json changes.
#
#   cockpit/run.sh npm run build
#   cockpit/run.sh -p 8080 npm run dev        publish a port
#   IMAGE=mcr.microsoft.com/playwright:v1.65.1-noble cockpit/run.sh npm run screenshots
#
# The tree is mounted, dist/ and test-results/ are written into it.

set -e

HERE=$(cd "$(dirname "$0")" && pwd)
TOP=$(cd "$HERE/.." && pwd)
ENGINE=${ENGINE:-$(command -v podman || command -v docker)}
IMAGE=${IMAGE:-docker.io/library/node:22-bookworm-slim}
VOLUME=${NODE_MODULES_VOLUME:-gluster-block-cockpit-node-modules}

[ -n "$ENGINE" ] || { echo "run.sh: neither podman nor docker found" >&2; exit 1; }

PORTS=
while [ $# -gt 0 ]; do
	case "$1" in
	-p) PORTS="$PORTS -p $2:$2"; shift 2 ;;
	*) break ;;
	esac
done
[ $# -gt 0 ] || { echo "usage: cockpit/run.sh [-p port] <command>" >&2; exit 1; }

TTY=
[ -t 0 ] && TTY=-it

# a separate volume per image: playwright and node have other platforms of binaries
case "$IMAGE" in
*playwright*) VOLUME="$VOLUME-playwright" ;;
esac

exec "$ENGINE" run --rm $TTY $PORTS \
	-v "$TOP":/src -v "$VOLUME":/src/cockpit/node_modules -w /src/cockpit \
	-e CI -e GB_FIXTURES -e GB_SCENARIO -e GITHUB_ACTIONS \
	"$IMAGE" sh -c '
		hash=$(sha256sum package-lock.json | cut -d" " -f1)
		if [ "$(cat node_modules/.lock-hash 2>/dev/null)" != "$hash" ]; then
			npm ci --no-audit --no-fund --loglevel=error >/dev/null || exit 1
			echo "$hash" > node_modules/.lock-hash
		fi
		exec "$@"' sh "$@"
