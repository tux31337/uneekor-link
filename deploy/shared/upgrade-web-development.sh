#!/usr/bin/env bash
# Only for the published Seoul web build. Confirm five minutes of app idle time
# and run Test-AdminAccess.ps1 before activation. Dashboard polling is read-only.
set -Eeuo pipefail
umask 077
cd "$(dirname "$(realpath "$0")")"
[[ $EUID == 0 && $PWD =~ ^/root/link-web-check-[a-zA-Z0-9]{8}$ && $(stat -c %u:%a .) == 0:700 ]]
[[ $# == 2 && $2 =~ ^[a-f0-9]{64}$ ]]
exec 9>/run/lock/link-shared-account.lock
flock -n 9
candidate=$2
prior=6d4283d07d0c4cf8ac81d662e5ebf658691170ddc21dd2a5a82bd3f3926a11bf
old=/usr/local/lib/link-shared/link-server-web-023
new=/usr/local/lib/link-shared/link-server-web-dev-023
unit=/etc/systemd/system/link-shared.service
drop=$unit.d/023-development.conf
admin=$unit.d/023-admin.conf
sha() { sha256sum "$1" | cut -d' ' -f1; }
running() { sha "/proc/$(systemctl show link-shared -p MainPID --value)/exe"; }
health() {
    for _ in {1..30}; do
        if [[ $(curl --max-time 2 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8789/healthz) == 204 ]]; then break; fi
        sleep .4
    done
    [[ $(running) == "$1" && $(ss -lntH 'sport = :18790' | awk '{print $4}') == 127.0.0.1:18790 ]]
    [[ $(curl -fsS --max-time 5 http://127.0.0.1:18790/) == *"$2"* ]]
    [[ $(curl -fsS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:8789/healthz) == 204 ]]
    [[ $(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:18790/admins) == 401 ]]
}
restore() {
    trap - EXIT
    if [[ -f $drop ]]; then mv -T "$drop" "$backup/disabled.conf"; fi
    systemctl daemon-reload
    systemctl restart link-shared
    health "$prior" 'id="otp"'
    echo 'Previous web service restored with current databases'
}
idle() {
    local peers
    peers=$(ss -ntH state established '( sport = :8789 or dport = :8789 )')
    [[ -z $peers ]] || { echo 'Shared service in use'; return 1; }
}
[[ $(sha "$old") == "$prior" && $(sha link-server) == "$candidate" && $candidate != "$prior" ]]
[[ $(sha "$admin") == 4cc0c511d13c7d13844c983ac7e6576be07df28f33220a42781e2e8551853ba4 ]]
[[ $(sha /etc/link-personal/Caddyfile) == 1f21078e89bc0de807e1f6e8e1f115a736987634da4541f54215d15512c3cabc ]]
base="$unit.d/015-account.conf $unit.d/019-controls.conf $unit.d/019-games.conf $admin"
drops=$(systemctl show link-shared -p DropInPaths --value)
if [[ $1 == rollback ]]; then
    [[ $drops == "$base $drop" && $(running) == "$candidate" && $(sha "$drop") == "$(sha 023-development.conf)" ]]
    idle
    backup=$(mktemp -d "$PWD/rollback-XXXXXXXX")
    restore
    exit 0
fi
[[ $1 == activate && $drops == "$base" && $(running) == "$prior" && ! -e $drop ]]
for service in link-server link-shared link-pilot link-proxy; do systemctl is-active --quiet "$service"; done
idle
backup=$(mktemp -d "$PWD/before-XXXXXXXX")
echo "Protected backup $backup"
cp -p "$old" "$unit" "$unit.d/"*.conf /etc/link-admin-read/{web.json,web.key,alias.key} "$backup/"
python3 -B - "$backup" <<'PY'
from check_admin import LIVE,Path,reader,require,snapshot
import sys,time
snapshot(LIVE,Path(sys.argv[1])/'online.sqlite3',switching=True)
now=int(time.time()*1000)
with reader(Path(str(LIVE)+'.admin-web')) as db:
    require(not db.execute("SELECT 1 FROM challenges WHERE expires>?",(now,)).fetchone(),'authentication pending')
    require(not db.execute("SELECT 1 FROM audit WHERE at_ms>? AND action NOT LIKE 'GET %'",(now-30000,)).fetchone(),'recent admin change')
PY
if [[ ! -e $new ]]; then install -m 0755 link-server "$new"; fi
[[ $(sha "$new") == "$candidate" && $(running) == "$prior" ]]
idle
trap 'restore; exit 1' EXIT
systemctl stop link-shared
python3 -B - "$backup" <<'PY'
from check_admin import LIVE,Path,reader,integrity,snapshot,require
import sys,sqlite3,time
backup=Path(sys.argv[1])
snapshot(LIVE,backup/'stopped.sqlite3',switching=True)
with reader(Path(str(LIVE)+'.admin-web')) as db,sqlite3.connect(backup/'admin-web') as copy:
    db.backup(copy)
    integrity(copy)
    require(not copy.execute('SELECT 1 FROM challenges WHERE expires>?',(int(time.time()*1000),)).fetchone(),'authentication pending')
    require(copy.execute("SELECT 1 FROM admins WHERE role='super' AND enabled=1 AND factor IS NOT NULL AND invite IS NULL").fetchone(),'missing super')
PY
install -m 0644 023-development.conf "$drop"
systemctl daemon-reload
systemctl start link-shared
health "$candidate" 'data-password-min="8"'
python3 -B - "$backup" <<'PY'
from check_admin import LIVE,Path,reader,require,verify_live,integrity
import sys
backup=Path(sys.argv[1])
verify_live(backup/'stopped.sqlite3')
with reader(backup/'admin-web') as before, reader(Path(str(LIVE)+'.admin-web')) as after:
    integrity(after)
    for table in ('admins','meta','networks','recovery','changes'):
        sql='SELECT * FROM '+table+' ORDER BY rowid'
        require(before.execute(sql).fetchall()==after.execute(sql).fetchall(),'changed '+table)
PY
trap - EXIT
echo 'Development policy active, existing web and app state verified'
