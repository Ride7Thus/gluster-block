EXTRA_DIST = replace-node.sh wait-for-bricks.sh upgrade_activities.sh            \
			 make_rpms.sh make_debs.sh install_deps.sh                          \
			 gluster-block.logrotate

# alerts, a Prometheus example and the Grafana dashboard (docs/monitoring.md)
monitoringdir = $(datadir)/gluster-block/monitoring
dist_monitoring_DATA = monitoring/gluster-block.rules.yml                     \
                       monitoring/prometheus.yml                              \
                       monitoring/gluster-block-dashboard.json

DISTCLEANFILES = Makefile.in

CLEANFILES = *~

install-data-local:
	$(MKDIR_P) $(DESTDIR)$(GLUSTER_BLOCKD_LIBEXECDIR);                           \
	$(INSTALL_DATA) -m 755 $(top_srcdir)/extras/wait-for-bricks.sh               \
		$(DESTDIR)$(GLUSTER_BLOCKD_LIBEXECDIR)/wait-for-bricks.sh;               \
	$(INSTALL_DATA) -m 755 $(top_srcdir)/extras/upgrade_activities.sh            \
		$(DESTDIR)$(GLUSTER_BLOCKD_LIBEXECDIR)/upgrade_activities.sh;            \
	$(MKDIR_P) $(DESTDIR)$(GLUSTER_BLOCKD_LOGROTATEDIR);                         \
	$(INSTALL_DATA) gluster-block.logrotate                               \
		$(DESTDIR)$(GLUSTER_BLOCKD_LOGROTATEDIR)/gluster-block;

uninstall-local:
	rm -f $(DESTDIR)$(GLUSTER_BLOCKD_LIBEXECDIR)/wait-for-bricks.sh              \
		$(DESTDIR)$(GLUSTER_BLOCKD_LIBEXECDIR)/upgrade_activities.sh             \
		$(DESTDIR)$(GLUSTER_BLOCKD_WORKDIR)/gb_upgrade.status                    \
		$(DESTDIR)$(GLUSTER_BLOCKD_LOGROTATEDIR)/gluster-block;
