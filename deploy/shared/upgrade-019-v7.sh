#!/usr/bin/env bash
# Run check and activate from a root-owned staging directory with the tested binary.
set -Eeuo pipefail
umask 077
[[ $EUID == 0 && $# == 2 && ( $1 == check || $1 == activate ) && $2 =~ ^[0-9a-f]{64}$ ]]
exec 9>/run/lock/link-shared-account.lock
flock -n 9
cd "$(dirname "$(realpath "$0")")"
[[ $PWD == /etc/link-shared/019-v7 && $(stat -c %u:%a .) == 0:700 ]]
bin=/usr/local/lib/link-shared/link-server-account
unit=/etc/systemd/system/link-shared.service
account=$unit.d/015-account.conf
feature=$unit.d/019-controls.conf
games=$unit.d/019-games.conf
previous=e13f7f23e34f81afe7fef501d031f7b4e51c1c38bb3b38559c57cf0909c8d862
candidate=$2
sha() { sha256sum "$1" | cut -d' ' -f1; }
running() { sha "/proc/$(systemctl show link-shared -p MainPID --value)/exe"; }
[[ $(systemctl show link-shared -p DropInPaths --value) == "$account $feature" && ! -e $games ]]
[[ $(sha "$unit") == 1cdf5a5264b80e2f0ed607b97c74d06ea46ae3823fb80c9aeaa4efe5d8f705c3 ]]
[[ $(sha "$account") == e1a2e4abb4e1137e0afd532fed688890b4493a14a5ca41b8bb047042bd9cc4ef ]]
[[ $(sha "$feature") == 13fc7775678eb9ae47211e259e317e1c1f2aaab4c3f4a3dd953fc89430403901 ]]
[[ $(sha link-server) == "$candidate" && "$candidate" != "$previous" ]]
[[ $(stat -c %u:%a link-server) == 0:755 ]]
[[ $(running) == "$previous" && $(sha "$bin") == "$previous" ]]
[[ $(sed -n 's/^LINK_IP=//p' /etc/link-personal/address.env) == 54.180.163.150 ]]
for service in link-server link-pilot link-shared link-proxy; do systemctl is-active --quiet "$service"; done
backup=$(mktemp -d /root/link-shared-before-019-v7-XXXXXXXX)
echo "Protected backup $backup"
cp -p "$bin" "$unit" "$account" "$feature" /etc/link-personal/Caddyfile /etc/link-shared/{shared.env,account.key} "$backup/"
[[ $(sha "$backup/link-server-account") == "$previous" ]]
python3 migration-019.py backup "$backup/online.sqlite3"
unshare --net python3 check-019-v7.py compare-copy "$backup/online.sqlite3"
[[ $1 == activate ]] || exit 0

health() {
    for attempt in {1..30}; do
        if systemctl is-active --quiet link-shared && [[ $(running) == "$1" ]] &&
            [[ $(curl -s --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:8789/healthz) == 204 ]]; then
            return 0
        fi
        sleep .4
    done
    return 1
}
stage=$(mktemp -d /usr/local/lib/link-shared/.v7-XXXXXXXX)
install -m 0755 link-server "$stage/new"
[[ $(sha "$stage/new") == "$candidate" ]]
recover() {
    trap - EXIT
    echo 'Disabling game start and retaining the latest database.' >&2
    systemctl stop link-shared
    if [[ -e $games ]]; then mv -T "$games" "$backup/019-games.conf"; fi
    # Only the new binary understands game commands already journaled by v7.
    expected=$(sha "$bin")
    [[ $expected == "$candidate" || $expected == "$previous" ]]
    systemctl daemon-reload
    systemctl start link-shared
    health "$expected"
    echo "Serving v4-v6 with $(running)" >&2
    exit 1
}
trap recover EXIT
systemctl stop link-shared
python3 migration-019.py backup "$backup/stopped.sqlite3"
printf '[Service]\nEnvironment=LINK_GAME_START=1\n' > "$backup/games.conf"
install -m 0644 "$backup/games.conf" "$games"
mv -Tf "$stage/new" "$bin"
systemctl daemon-reload
systemctl start link-shared
health "$candidate"
grep -zqx 'LINK_GAME_START=1' "/proc/$(systemctl show link-shared -p MainPID --value)/environ"
python3 check-019-v7.py verify "$backup/stopped.sqlite3"
for path in healthz v1/devices v1/controllers; do
    expected=401
    if [[ $path == healthz ]]; then expected=204; fi
    [[ $(curl -sS --max-time 5 --connect-to 54.180.163.150:443:127.0.0.1:443 -o /dev/null \
        -w '%{http_code}' "https://54.180.163.150/shared/$path") == "$expected" ]]
done
health "$candidate"
trap - EXIT
rmdir "$stage"
systemctl show link-shared -p ActiveEnterTimestamp -p NRestarts
echo "Running 019 v7 $(running)"
