# Level 2 stand of the Cockpit plugin (make devel-container): the real
# Cockpit with systemd (cockpit.socket, login, administrative access through
# sudo) and the mock gluster-block-apid on its unix socket as a service. The
# plugin (dist/) and the mock are mounted: a rebuild shows on reload.
#
# http://localhost:9090/gluster-block, user admin, password admin. Runs
# privileged with systemd as PID 1.
FROM docker.io/library/rockylinux:9

RUN dnf module enable -y -q nodejs:20 \
 && dnf install -y -q systemd cockpit-ws cockpit-bridge cockpit-system sudo nodejs passwd \
 && dnf clean all \
 && useradd -m -G wheel admin && echo admin | passwd --stdin admin >/dev/null \
 && echo 'admin ALL=(ALL) NOPASSWD: ALL' > /etc/sudoers.d/admin \
 && mkdir -p /etc/cockpit \
 && printf '[WebService]\nAllowUnencrypted = true\n' > /etc/cockpit/cockpit.conf \
 && printf '[Unit]\nDescription=mock gluster-block-apid\n\n[Service]\nPassEnvironment=GB_SCENARIO\nExecStart=/usr/bin/node /opt/mock-apid/server.mjs --unix /run/gluster-block/api.sock\n\n[Install]\nWantedBy=multi-user.target\n' \
        > /etc/systemd/system/gb-mock-apid.service \
 && systemctl enable cockpit.socket gb-mock-apid.service \
 && systemctl mask console-getty.service getty@tty1.service

STOPSIGNAL SIGRTMIN+3
EXPOSE 9090
CMD ["/sbin/init"]
