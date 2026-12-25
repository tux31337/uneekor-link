#!/usr/bin/env bash
# Seoul 19:01 baseline. Run Test-AdminAccess.ps1 first and keep a second SSH connection.
set -Eeuo pipefail
umask 077
cd "$(dirname "$(realpath "$0")")"
[[ $EUID == 0 && $PWD =~ ^/root/link-web-check-[a-zA-Z0-9]{8}$ && $(stat -c %u:%a .) == 0:700 ]]
[[ $# == 2 && $2 =~ ^[a-f0-9]{64}$ ]]
exec 9>/run/lock/link-shared-account.lock
flock -n 9
action=$1
candidate=$2
proxy=/etc/link-personal/Caddyfile
old=/usr/local/lib/link-shared/link-server-admin-023
new=/usr/local/lib/link-shared/link-server-web-023
unit=/etc/systemd/system/link-shared.service
drop=$unit.d/023-admin.conf
registry=/etc/link-admin-read
db=/var/lib/link-shared/account-pc.sqlite3
web=$db.admin-web
prior=dcd1ed9aafac6158f9c5d4548ddaaf0df8cae05628e9af3e6596195c58d25cd0
previous=87c2c81ab056e25f39c8d5fd37b38384caaddf51186aacd83cbc087a0bc6685f
sha() { sha256sum "$1" | cut -d' ' -f1; }
running() { sha "/proc/$(systemctl show link-shared -p MainPID --value)/exe"; }
status() {
    curl --connect-to 54.180.163.150:443:127.0.0.1:443 --max-time 5 -sS -o /dev/null -w '%{http_code}' "https://54.180.163.150$1"
}
health() {
    for _ in {1..25}; do
        if [[ $(status /shared/healthz) == 204 ]]; then break; fi
        sleep 1
    done
    [[ $(status /shared/healthz) == 204 && $(status /shared/v1/devices) == 401 ]]
    [[ $(status /shared/admin/) == 404 && $(status /admin/) == 403 && $(status /admin/web.js) == 403 ]]
}
connections() {
    ss -ntH state established '( sport = :8789 or dport = :8789 or sport = :18790 )'
}
idle() {
    # Caddy can keep the upstream from health() open after the external client exits.
    # Do not count this drain time toward the five-minute QR lifetime.
    local peers
    for _ in {1..150}; do
        peers=$(connections)
        [[ -n $peers ]] || break
        sleep 1
    done
    echo 'Checking five uninterrupted idle minutes'
    for _ in {1..301}; do
        peers=$(connections)
        [[ -z $peers ]] || { echo 'Application or admin in use' >&2; return 1; }
        sleep 1
    done
    peers=$(connections)
    [[ -z $peers ]]
}
snapshot() {
    python3 -B -c 'import sys; from check_admin import LIVE,Path,snapshot; snapshot(LIVE,Path(sys.argv[1]),switching=True)' "$1"
}
close_route() {
    [[ $(sha saved/Caddyfile) == "$previous" ]]
    install -m 0644 saved/Caddyfile "$proxy"
    systemctl restart link-proxy
    health
}
# Emergency closure only needs the saved, pinned proxy. Do not restore passwords.
if [[ $action == close ]]; then
    [[ $(sha "$proxy") == "$(sha Caddyfile.web)" ]]
    close_route
    exit 0
fi
[[ $(sha link-server) == "$candidate" && $(sha "$old") == "$prior" ]]
[[ $(sha "$proxy") == "$previous" ]]
[[ $(systemctl show link-shared -p DropInPaths --value) == "$unit.d/015-account.conf $unit.d/019-controls.conf $unit.d/019-games.conf $drop" ]]
printf '%s  %s\n' \
  1cdf5a5264b80e2f0ed607b97c74d06ea46ae3823fb80c9aeaa4efe5d8f705c3 "$unit" \
  e1a2e4abb4e1137e0afd532fed688890b4493a14a5ca41b8bb047042bd9cc4ef "$unit.d/015-account.conf" \
  13fc7775678eb9ae47211e259e317e1c1f2aaab4c3f4a3dd953fc89430403901 "$unit.d/019-controls.conf" \
  cfeae951a30927f60db991e7c5785b479936a35e0b95902e3426cd14b6846918 "$unit.d/019-games.conf" \
  a563843e11cbce39c557bd429ebb787d56f49d51d9bbb3292cd9b36b37a60cdf /usr/local/bin/link-caddy \
  52b1c0c918a2e1af45d73e2afe3041a88aa0fabc3ebffb2178ec00d65a824a2a /etc/systemd/system/link-proxy.service \
  6dcccacce399808d5fde48eadbc7da9e8ada066fbff8fc9489189adeafd01101 /etc/systemd/system/link-proxy.service.d/shared.conf | sha256sum --quiet -c -
for service in link-server link-shared link-pilot link-proxy; do systemctl is-active --quiet "$service"; done
case "$action" in check|prepare|publish) ;; *) exit 2 ;; esac
# The first line comes from the separately checked deployment PC's SSH connection.
read -r deployment
python3 -B web_proxy.py <<<"$deployment"
health
if [[ $action == publish ]]; then
    [[ $(running) == "$candidate" && $(sha "$drop") == "$(sha 023-web.conf)" ]]
    cmp -s "$registry/web.json" web.json
    cmp -s saved/Caddyfile "$proxy"
    python3 -B - <<'PY'
from check_admin import LIVE, Path, reader, require
with reader(Path(str(LIVE)+'.admin-web')) as db:
    require(db.execute("""SELECT count(*) FROM admins a JOIN meta m ON a.id=m.first_id
        WHERE a.role='super' AND a.designated=0 AND a.enabled=1 AND a.factor IS NOT NULL
        AND EXISTS(SELECT 1 FROM audit WHERE actor=a.name AND action='GET /admins'
                   AND status=200 AND at_ms>=a.last_login)""").fetchone()==(1,), 'check first super and member list')
PY
    idle
    [[ $(sha "$proxy") == "$previous" && $(running) == "$candidate" ]]
    snapshot "$PWD/saved/pre-publish-$(date +%s).sqlite3"
    trap 'trap - EXIT; close_route; exit 1' EXIT
    install -m 0640 -g link-proxy Caddyfile.web "$proxy"
    systemctl restart link-proxy
    health
    trap - EXIT
    echo 'Ready for allowed-network verification'
    exit 0
fi
[[ $(running) == "$prior" && $(sha "$drop") == c6fbd7def8deba60532326eaf8cdb83ad7ec783442f651914f7b037a39998064 ]]
unshare --net python3 -B check_web.py
[[ $action == prepare ]] || exit 0
# The second line must be the independently confirmed grant fingerprint.
read -r confirmed
[[ $confirmed =~ ^[a-f0-9]{12}$ ]]
[[ ! -e saved && ! -e $web && ! -e $new && ! -e $registry/web.key && ! -e $registry/web.json ]]
idle
mkdir -m 0700 saved
snapshot "$PWD/saved/online.sqlite3"
exec 8<"$registry"
flock -n 8
cp -p "$unit" "$unit.d/"*.conf "$proxy" "$old" "$registry/readers.json" "$registry/alias.key" saved/
[[ $(running) == "$prior" && $(sha saved/Caddyfile) == "$previous" && $(sha "$proxy") == "$previous" ]]
# Before the first successful web login the old grant is still authoritative.
restore_before_login() {
    trap - EXIT
    systemctl stop link-shared
    install -m 0644 saved/023-admin.conf "$drop"
    systemctl daemon-reload
    systemctl start link-shared
    health
    exit 1
}
trap restore_before_login EXIT
systemctl stop link-shared
snapshot "$PWD/saved/stopped.sqlite3"
cp -p "$db".admin-access* "$db".seoul-diagnostics* saved/
openssl rand -hex 32 > saved/web.key
install -m 0640 -g link-shared saved/web.key "$registry/web.key"
install -m 0640 -g link-shared web.json "$registry/web.json"
python3 -B - "$confirmed" <<'PY'
import hashlib,json,sys
from check_admin import Path,require
from admin_web import migrate
folder=Path('saved').resolve()
registry=folder/'readers.json'
entries=json.loads(registry.read_bytes())
require(len(entries)==1, 'review current readers')
gid=entries[0]['grant_id']
require(hashlib.sha256(gid.encode()).hexdigest()[:12]==sys.argv[1], 'confirm current grant')
migrate(folder/'account-pc.sqlite3.admin-access', registry, Path('web.json'), gid, folder/'admin-web')
PY
install -m 0600 -o link-shared -g link-shared saved/admin-web "$web"
install -m 0755 link-server "$new"
install -m 0644 023-web.conf "$drop"
systemctl daemon-reload
systemctl start link-shared
health
[[ $(running) == "$candidate" && $(ss -lntH 'sport = :18790' | awk '{print $4}') == 127.0.0.1:18790 ]]
curl -fsS --max-time 5 http://127.0.0.1:18790/ | grep 'id="otp"' >/dev/null
[[ $(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:18790/admins) == 401 ]]
python3 -B -c 'from check_admin import Path,verify_live; verify_live(Path("saved/stopped.sqlite3").resolve())'
trap - EXIT
echo 'Tunnel only. Complete MFA and open the administrator list before publishing.'
