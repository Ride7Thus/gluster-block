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
# Check the monitoring files in containers: the alert rules and their unit
# tests, the example Prometheus configuration (promtool), the Grafana
# dashboard (JSON, every panel has queries, every metric they use exists),
# and, given as arguments, metrics files written by gluster-blockd (the
# functional tests keep them in build/functional/metrics).
#
# Exit 0 ok, 1 a check failed, 77 docker/podman missing.
#
#   PROM_IMAGE    image with promtool [prom/prometheus:latest]
#   PYTHON_IMAGE  image with python3 [python:3-slim]

set -eu

TOP=$(cd "$(dirname "$0")/../.." && pwd)
PROM=${PROM_IMAGE:-prom/prometheus:latest}
PY=${PYTHON_IMAGE:-python:3-slim}
ENGINE=$(command -v docker || command -v podman || true)
[ -n "$ENGINE" ] || { echo "monitoring-check: docker or podman needed"; exit 77; }

promtool() {
	"$ENGINE" run --rm -i -v "$TOP:/w:ro" -w /w --entrypoint promtool "$PROM" "$@"
}

echo "monitoring-check: rules"
promtool check rules extras/monitoring/gluster-block.rules.yml
promtool test rules tests/compat/monitoring/rules.test.yml

echo "monitoring-check: prometheus.yml"
# with the rule file where it is in the tree, not where it is installed
sed 's#/usr/share/gluster-block/monitoring/#/w/extras/monitoring/#' \
	"$TOP/extras/monitoring/prometheus.yml" |
	"$ENGINE" run --rm -i -v "$TOP:/w:ro" --entrypoint sh "$PROM" \
		-c 'cat > /tmp/p.yml && promtool check config --syntax-only /tmp/p.yml'

echo "monitoring-check: dashboard"
"$ENGINE" run --rm -i -v "$TOP:/w:ro" "$PY" python3 - <<'EOF'
import json, re
d = json.load(open("/w/extras/monitoring/gluster-block-dashboard.json"))
known = set(re.findall(r"\[GB_M_[A-Z_]+\] = \{\"(gluster_block_[a-z_]+)\"",
                       open("/w/utils/metrics.c").read()))
assert known, "no families found in utils/metrics.c"
exprs = []
def walk(p):
    for t in p.get("targets", []):
        exprs.append(t.get("expr", ""))
    for c in p.get("panels", []):
        walk(c)
for p in d["panels"]:
    walk(p)
for v in d.get("templating", {}).get("list", []):
    if v.get("type") == "query":
        q = v.get("query")
        exprs.append(q["query"] if isinstance(q, dict) else q)
assert d["uid"] and d["title"], "uid and title"
assert all(e for e in exprs), "a panel without a query"
used = set(re.findall(r"gluster_block_[a-z_]+", " ".join(exprs)))
used = {re.sub(r"_(bucket|sum|count)$", "", u) for u in used}
unknown = used - known
assert not unknown, "the dashboard uses unknown metrics: %s" % sorted(unknown)
print("dashboard: %d panels, %d queries, %d of %d metrics"
      % (len(d["panels"]), len(exprs), len(used), len(known)))
EOF

for f in "$@"; do
	echo "monitoring-check: $f"
	"$ENGINE" run --rm -i --entrypoint promtool "$PROM" check metrics < "$f"
done

echo "monitoring-check: ok"
