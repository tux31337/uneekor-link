#!/usr/bin/env bash
# Install this directory and the checked musl binary as root before use.
set -Eeuo pipefail
umask 077
[[ $EUID == 0 && $# == 1 && ( $1 == check || $1 == activate ) ]]
exec 9>/run/lock/link-shared-account.lock
flock -n 9
cd "$(dirname "$(realpath "$0")")"
[[ $PWD == /etc/link-shared/019 && $(stat -c %u:%a .) == 0:700 ]]
bin=/usr/local/lib/link-shared/link-server-account
unit=/etc/systemd/system/link-shared.service
account=$unit.d/015-account.conf
feature=$unit.d/019-controls.conf
proxy=/etc/link-personal/Caddyfile
old=fff98bbb49ddfc579743617ed8e21e8757ab1197aa6452379d297536e7b4008b
new=e13f7f23e34f81afe7fef501d031f7b4e51c1c38bb3b38559c57cf0909c8d862
sha() { sha256sum "$1" | cut -d' ' -f1; }
running() { sha "/proc/$(systemctl show link-shared -p MainPID --value)/exe"; }
[[ $(systemctl show link-shared -p DropInPaths --value) == "$account" && ! -e $feature ]]
[[ $(sha "$unit") == 1cdf5a5264b80e2f0ed607b97c74d06ea46ae3823fb80c9aeaa4efe5d8f705c3 ]]
[[ $(sha "$account") == e1a2e4abb4e1137e0afd532fed688890b4493a14a5ca41b8bb047042bd9cc4ef ]]
[[ $(sha "$proxy") == 26c54179fe3c825cb36018416f6df2bbc0063f463d9f0add117fed863aec0dc3 ]]
[[ $(sha /etc/link-personal/legacy-routes.caddy) == b0e26c1599dc03b25b1f95a124e463fee51c5feca89ae501d7ea4ef28c4ae4a2 ]]
[[ $(sha /etc/systemd/system/link-proxy.service.d/shared.conf) == 6dcccacce399808d5fde48eadbc7da9e8ada066fbff8fc9489189adeafd01101 ]]
[[ $(running) == "$old" && $(sha "$bin") == "$old" && $(sha link-server) == "$new" ]]
for service in link-server link-pilot link-shared link-proxy; do systemctl is-active --quiet "$service"; done
ip=$(sed -n 's/^LINK_IP=//p' /etc/link-personal/address.env)
[[ $ip == 54.180.163.150 ]]
backup=$(mktemp -d /root/link-shared-before-019-XXXXXXXX)
echo "Protected backup $backup"
cp -p "$bin" "$unit" "$account" "$proxy" /etc/link-personal/legacy-routes.caddy \
    /etc/systemd/system/link-proxy.service /etc/systemd/system/link-proxy.service.d/*.conf \
    /etc/link-personal/{address,test}.env /etc/link-pilot/pilot.env /etc/link-shared/{shared.env,account.key} "$backup/"
[[ $(sha "$backup/link-server-account") == "$old" ]]
python3 migration-019.py backup "$backup/online.sqlite3"
unshare --net python3 migration-019.py test "$backup/online.sqlite3"
# Preserve the TLS vhost, legacy source restriction and all private listeners verbatim.
python3 - "$proxy" "$backup" <<'PY'
from pathlib import Path
import sys
original = Path(sys.argv[1]).read_text()
routes = Path('routes.caddy').read_text()
start = routes.index('            @unlink {')
end = routes.index('            respond 404', start)
if original.count(routes[:start] + routes[end:]) != 1:
    raise SystemExit('Existing route block differs')
Path(sys.argv[2], 'Caddyfile.next').write_text(original.replace(routes[:start] + routes[end:], routes))
PY
/usr/local/bin/link-caddy adapt --adapter caddyfile --config "$backup/Caddyfile.next" \
    --envfile /etc/link-personal/address.env --envfile /etc/link-personal/test.env \
    --envfile /etc/link-pilot/pilot.env --envfile /etc/link-shared/shared.env > /dev/null
echo "Proxy candidate $(sha "$backup/Caddyfile.next")"
[[ $1 == activate ]] || exit 0

health() {
    for attempt in {1..25}; do
        if systemctl is-active --quiet link-shared && [[ $(running) == "$1" ]] &&
            [[ $(curl -s --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:8789/healthz) == 204 ]]; then
            return 0
        fi
        sleep .4
    done
    return 1
}
check_path() {
    local code
    code=$(curl -s --max-time 4 --connect-to "$ip:443:127.0.0.1:443" -X "$1" -o /dev/null -w '%{http_code}' "https://$ip$2") || return 1
    [[ $code == "$3" ]] || { echo "Unexpected $1 $2 $code" >&2; return 1; }
}
stage=$(mktemp -d /usr/local/lib/link-shared/.release-019-XXXXXXXX)
install -m 0755 link-server "$stage/new"
install -m 0755 "$bin" "$stage/old"
[[ $(sha "$stage/new") == "$new" && $(sha "$stage/old") == "$old" ]]
started=0
proxy_changed=0
recover() {
    trap - EXIT
    echo 'Verification failed. Preserving the current database.' >&2
    if ((proxy_changed)); then
        install -m 0644 "$backup/Caddyfile" "$proxy"
        systemctl restart link-proxy
    fi
    systemctl stop link-shared
    if [[ -e $feature ]]; then mv -T "$feature" "$backup/019-controls.conf"; fi
    # Once the new server has touched the database, retain the compatible binary in v4 mode.
    if ((started == 0)); then mv -Tf "$stage/old" "$bin"; expected=$old; else expected=$new; fi
    systemctl daemon-reload
    systemctl start link-shared
    health "$expected"
    echo "Fallback v4 $(running)" >&2
    exit 1
}
trap recover EXIT
systemctl stop link-shared
python3 migration-019.py backup "$backup/stopped.sqlite3"
python3 migration-019.py legacy "$backup/stopped.sqlite3"
install -m 0644 019-controls.conf "$feature"
systemctl daemon-reload
mv -Tf "$stage/new" "$bin"
started=1
systemctl start link-shared
health "$new"
python3 migration-019.py verify "$backup/stopped.sqlite3"
proxy_changed=1
install -m 0644 "$backup/Caddyfile.next" "$proxy"
systemctl restart link-proxy
for i in {1..20}; do
    if check_path GET /shared/healthz 204; then break; fi
    sleep .5
done
check_path GET /shared/healthz 204
for path in / /healthz /pilot/healthz /docs/ /v1/devices; do check_path GET "$path" 403; done
for path in /shared/v1/pc/enroll /shared/accounts/info /shared/v1/devices/bad/unlink /shared/v1/controllers/challenges; do check_path GET "$path" 404; done
check_path GET /shared/v1/controllers 401
check_path GET /shared/v1/devices 401
check_path GET /shared/v1/pc 401
health "$new"
trap - EXIT
mv -T "$stage/old" "$backup/verified-017"
rmdir "$stage"
systemctl show link-shared -p ActiveState -p ActiveEnterTimestamp -p NRestarts
echo "Running 019 $(running)"
