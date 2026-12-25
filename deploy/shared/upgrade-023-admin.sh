#!/usr/bin/env bash
# Run check first. Activate only during a confirmed maintenance window after Test-AdminAccess.ps1.
set -Eeuo pipefail
umask 077
[[ $EUID == 0 && $# == 2 && $2 =~ ^[a-f0-9]{64}$ ]]
action=$1
candidate=$2
case "$action" in check|activate|rollback) ;; *) exit 2 ;; esac
cd "$(dirname "$(realpath "$0")")"
[[ $PWD == /root/link-admin-check-* && $(stat -c %u:%a .) == 0:700 ]]
exec 9>/run/lock/link-shared-account.lock
flock -n 9

unit=/etc/systemd/system/link-shared.service
account=$unit.d/015-account.conf
feature=$unit.d/019-controls.conf
games=$unit.d/019-games.conf
admin=$unit.d/023-admin.conf
registry=/etc/link-admin-read
command=/usr/local/sbin/link-admin-readers
old=/usr/local/lib/link-shared/link-server-account
new=/usr/local/lib/link-shared/link-server-admin-023
v7=f699b0034ff3100cdb405b5887474c8c13dcbeefab6a1e25a69b4927b100beed
sha() { sha256sum "$1" | cut -d' ' -f1; }
running() { sha "/proc/$(systemctl show link-shared -p MainPID --value)/exe"; }
[[ $(sha "$old") == "$v7" && $(sha link-server) == "$candidate" && $candidate != "$v7" ]]
[[ $(sha "$unit") == 1cdf5a5264b80e2f0ed607b97c74d06ea46ae3823fb80c9aeaa4efe5d8f705c3 ]]
[[ $(sha "$account") == e1a2e4abb4e1137e0afd532fed688890b4493a14a5ca41b8bb047042bd9cc4ef ]]
[[ $(sha "$feature") == 13fc7775678eb9ae47211e259e317e1c1f2aaab4c3f4a3dd953fc89430403901 ]]
[[ $(sha "$games") == cfeae951a30927f60db991e7c5785b479936a35e0b95902e3426cd14b6846918 ]]
[[ $(sha /etc/link-personal/Caddyfile) == 87c2c81ab056e25f39c8d5fd37b38384caaddf51186aacd83cbc087a0bc6685f ]]
[[ $(sed -n 's/^LINK_IP=//p' /etc/link-personal/address.env) == 54.180.163.150 ]]
drops=$(systemctl show link-shared -p DropInPaths --value)
if [[ $action == rollback ]]; then
    [[ $drops == "$account $feature $games $admin" && $(sha "$admin") == "$(sha 023-admin.conf)" ]]
    [[ $(sha "$new") == "$candidate" ]]
else
    [[ $drops == "$account $feature $games" && ! -e $admin && $(running) == "$v7" ]]
    for service in link-server link-shared link-pilot link-proxy; do systemctl is-active --quiet "$service"; done
    listeners=$(ss -lntH 'sport = :18790')
    [[ -z $listeners ]]
    unshare --net python3 -B check_admin.py
    [[ $action == activate ]] || exit 0
fi

health() {
    for _ in {1..25}; do
        if systemctl is-active --quiet link-shared && [[ $(running) == "$1" ]] &&
            [[ $(curl --max-time 2 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8789/healthz) == 204 ]]; then
            return 0
        fi
        sleep .4
    done
    return 1
}
backup_config() {
    backup=$(mktemp -d /root/link-shared-before-023-XXXXXXXX)
    echo "Protected backup $backup"
    cp -p "$unit" "$account" "$feature" "$games" "$old" /etc/link-shared/account.key "$backup/"
}
backup_db() {
    python3 -B -c 'import sys; from check_admin import LIVE,Path,snapshot; snapshot(LIVE,Path(sys.argv[1]),switching=True)' "$1"
}
restore_v7() {
    trap - EXIT
    if [[ -f $admin ]]; then mv -T "$admin" "$backup/023-admin.conf"; fi
    systemctl daemon-reload
    systemctl restart link-shared
    health "$v7"
    [[ -z $(ss -lntH 'sport = :18790') ]]
    echo 'Serving v7 with the latest database'
}
if [[ $action == rollback ]]; then
    backup_config
    backup_db "$backup/latest.sqlite3"
    restore_v7
    exit 0
fi

# QR tickets live in memory for five minutes. Require a quiet application listener
# for that interval as well as a fresh DB check immediately before stopping.
for _ in {1..301}; do
    peers=$(ss -ntH '( sport = :8789 or dport = :8789 )')
    [[ -z $peers ]] || { echo 'Shared service in use. Retry during idle time.' >&2; exit 1; }
    sleep 1
done
backup_config
backup_db "$backup/online.sqlite3"
[[ $(running) == "$v7" && ! -e $admin ]]
if [[ ! -e $new ]]; then install -m 0755 link-server "$new"; fi
if [[ ! -e $command ]]; then install -m 0700 admin_readers.py "$command"; fi
[[ $(sha "$new") == "$candidate" && $(sha "$command") == "$(sha admin_readers.py)" ]]
if [[ ! -e $registry ]]; then
    install -d -m 0750 -g link-shared "$registry"
    openssl rand -hex 32 | install -m 0640 -g link-shared /dev/stdin "$registry/alias.key"
    printf '[]\n' | install -m 0640 -g link-shared /dev/stdin "$registry/readers.json"
fi
# Never re-enable previously issued credentials implicitly after rollback.
existing=$("$command" list)
[[ -z $existing ]]
peers=$(ss -ntH '( sport = :8789 or dport = :8789 )')
[[ -z $peers ]]
trap 'restore_v7; exit 1' EXIT
systemctl stop link-shared
backup_db "$backup/stopped.sqlite3"
install -m 0644 023-admin.conf "$admin"
systemctl daemon-reload
systemctl start link-shared
health "$candidate"
python3 -B -c 'import sys; from check_admin import Path,verify_live; verify_live(Path(sys.argv[1]))' "$backup/stopped.sqlite3"
[[ $(ss -lntH 'sport = :18790' | awk '{print $4}') == 127.0.0.1:18790 ]]
page=$(curl --max-time 4 -fsS http://127.0.0.1:18790/)
[[ $page == *'data-environment="seoul-dev"'* && $page == *'id="reader-name"'* ]]
[[ $(curl --max-time 4 -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:18790/accounts) == 401 ]]
for path in healthz v1/devices admin admin.js attempts system readers login logout; do
    case $path in healthz) status=204 ;; v1/devices) status=401 ;; *) status=404 ;; esac
    [[ $(curl -sS --max-time 5 --connect-to 54.180.163.150:443:127.0.0.1:443 -o /dev/null \
        -w '%{http_code}' "https://54.180.163.150/shared/$path") == "$status" ]]
done
health "$candidate"
trap - EXIT
echo 'Seoul admin enabled with no readers. Invite approved readers only.'
