#!/usr/bin/env bash
# Upgrade only the existing first-PC pilot. Preserve the proxy, logins, journal and account service.
set -euo pipefail
umask 077
[[ $EUID == 0 && $(uname -m) == x86_64 ]]
bin=/usr/local/lib/link-pilot/link-server
unit=/etc/systemd/system/link-pilot.service
db=/var/lib/link-pilot
printf '%s  %s\n' \
    820ca73941774727ca25b3fe91be354c4f0f664e0019ec5c1ebdbb2b88c94ac3 "$bin" \
    35b972277f32a85435181fc77de4cf4141e30ae1b97d293864a2b28bb6ea4a0a link-server \
    bd661b3a38b0d4c6647ece11e58178422ebf539721af9cbabb3f2723e544a76c link-pilot.service | sha256sum -c -
sed '/^Environment=LINK_WINDOW_CONTROLS_ONLY=1$/d' link-pilot.service | cmp - "$unit"
[[ -f "$db/first-pc.sqlite3" && -z $(systemctl show -p DropInPaths --value link-pilot) ]]
systemctl is-active --quiet link-pilot
systemctl is-active --quiet link-server
systemctl is-active --quiet link-proxy
source /etc/link-personal/address.env
[[ $LINK_IP == "${1:?expected host}" ]]
status() {
    curl --connect-to "$LINK_IP:443:127.0.0.1:443" --max-time 5 -s -o /dev/null -w '%{http_code}' "https://$LINK_IP$1"
}
[[ $(status /pilot/healthz) == 204 && $(status /healthz) == 204 ]]
backup=$(mktemp -d /root/link-before-v4-XXXXXXXX)
echo "Backup: $backup"
cp -p "$bin" "$unit" "$backup/"
rollback() {
    set +e
    systemctl stop link-pilot
    cp -p "$backup/link-server" "$bin"
    cp -p "$backup/link-pilot.service" "$unit"
    systemctl daemon-reload
    systemctl start link-pilot
    echo "Restored previous pilot executable and unit" >&2
}
trap rollback ERR
systemctl stop link-pilot
cp -a "$db" "$backup/"
install -m 0755 link-server "$bin"
install -m 0644 link-pilot.service "$unit"
systemd-analyze verify "$unit"
systemctl daemon-reload
systemctl start link-pilot
for attempt in {1..15}; do
    if [[ $(status /pilot/healthz) == 204 ]]; then break; fi
    sleep 1
done
[[ $(status /pilot/healthz) == 204 && $(status /pilot/v1/devices) == 401 ]]
[[ $(status /healthz) == 204 && $(status /v1/devices) == 401 ]]
systemctl is-enabled --quiet link-pilot
trap - ERR
echo 'Pilot upgrade complete'
