# Copyright (c) 2026 gluster-block contributors
# This file is part of gluster-block, licensed GPL-2.0-only OR LGPL-3.0-or-later.
#
# Cockpit plugin of gluster-block. Everything that needs node runs in a
# container (run.sh): nothing is installed on the machine.
#
#   make                 dist/: the plugin
#   make check           lint and unit tests
#   make dev             level 1: the plugin with the mock apid, http://localhost:8080
#   make devel-container level 2: real Cockpit with the mock apid,
#                        http://localhost:9090/gluster-block (admin / admin)
#   make devel-install   level 3, on a node: ~/.local/share/cockpit/gluster-block -> dist
#   make watch RSYNC=node1   level 3 from here: rebuild and copy dist/ to node1 on changes
#   make screenshots     every page in the scenarios, test-results/screenshots/<lang>/<theme>/<scenario>/<form>.png
#   make rpm             ../build/cockpit/rpms/cockpit-gluster-block-*.noarch.rpm

ENGINE ?= $(shell command -v podman || command -v docker)
RUN := ./run.sh
VERSION := $(shell ../version-gen.sh)
NAME := cockpit-gluster-block
OUT := ../build/cockpit
TARBALL := $(OUT)/$(NAME)-$(VERSION).tar.xz
PW_IMAGE := mcr.microsoft.com/playwright:v1.65.1-noble
RPM_IMAGE := docker.io/library/rockylinux:9
DEVEL_IMAGE := gluster-block-cockpit-devel
PORT ?= 8080

all: dist

dist:
	$(RUN) npm run build

lint:
	$(RUN) npm run lint

check:
	$(RUN) sh -c 'npm run lint && npm test'

pot:
	$(RUN) npm run pot

dev:
	$(RUN) -p $(PORT) sh -c 'node build.mjs --watch & exec node test/mock-apid/server.mjs --dev --port $(PORT)'

screenshots:
	IMAGE=$(PW_IMAGE) $(RUN) sh -c 'npm run build && npm run screenshots'

devel-container: dist
	$(ENGINE) build -q -t $(DEVEL_IMAGE) -f test/devel/Dockerfile .. >/dev/null
	@echo "Cockpit: http://localhost:9090/gluster-block (admin / admin), stop with: $(ENGINE) stop gb-cockpit-devel"
	$(ENGINE) run --rm -d --name gb-cockpit-devel --privileged -p 9090:9090 \
		-e GB_SCENARIO=$${GB_SCENARIO:-healthy} \
		-v $(CURDIR)/dist:/usr/share/cockpit/gluster-block:ro \
		-v $(CURDIR)/test/mock-apid:/opt/mock-apid:ro $(DEVEL_IMAGE) >/dev/null

devel-install: dist
	mkdir -p ~/.local/share/cockpit
	ln -sfn $(CURDIR)/dist ~/.local/share/cockpit/gluster-block

devel-uninstall:
	rm -f ~/.local/share/cockpit/gluster-block

watch:
	@test -n "$(RSYNC)" || { echo "make watch RSYNC=<node>"; exit 1; }
	$(RUN) sh -c 'node build.mjs --watch' & \
	while sleep 2; do rsync -a --delete dist/ $(RSYNC):.local/share/cockpit/gluster-block/; done

$(TARBALL): dist $(NAME).spec.in
	rm -rf $(OUT)/$(NAME)-$(VERSION) && mkdir -p $(OUT)/$(NAME)-$(VERSION)
	cp -a dist $(OUT)/$(NAME)-$(VERSION)/
	cp ../COPYING-GPLV2 ../COPYING-LGPLV3 $(OUT)/$(NAME)-$(VERSION)/
	sed 's/@VERSION@/$(VERSION)/' $(NAME).spec.in > $(OUT)/$(NAME)-$(VERSION)/$(NAME).spec
	# bsdtar of macOS packs extended attributes as ._* files
	COPYFILE_DISABLE=1 tar -C $(OUT) --exclude '._*' -cJf $@ $(NAME)-$(VERSION)
	rm -rf $(OUT)/$(NAME)-$(VERSION)

tarball: $(TARBALL)

rpm: $(TARBALL)
	$(ENGINE) run --rm -v $(abspath $(OUT)):/out $(RPM_IMAGE) sh -c \
		'dnf install -y -q rpm-build >/dev/null && \
		 rpmbuild -tb --define "_topdir /tmp/rpmbuild" /out/$(notdir $(TARBALL)) >/dev/null && \
		 mkdir -p /out/rpms && cp /tmp/rpmbuild/RPMS/noarch/*.rpm /out/rpms/'
	ls $(OUT)/rpms/

clean:
	rm -rf dist test-results playwright-report $(OUT)

.PHONY: all dist lint check pot dev screenshots devel-container devel-install devel-uninstall watch tarball rpm clean
