#!/usr/bin/env bash
# Run on the checked Seoul host. Keep the account DB, proxy and unit unchanged.
set -Eeuo pipefail
umask 077
[[ $EUID == 0 && $# == 1 && ( $1 == 017 || $1 == 015 ) ]]
exec 9>/run/lock/link-shared-account.lock
flock -n 9
bin=/usr/local/lib/link-shared/link-server-account
unit=/etc/systemd/system/link-shared.service
override=$unit.d/015-account.conf
old=9424397cd63494f3bce78202f72ff001de76039d3f6aa44a8f0a0a229f13b4b8
new=fff98bbb49ddfc579743617ed8e21e8757ab1197aa6452379d297536e7b4008b
sha() { sha256sum "$1" | cut -d' ' -f1; }
running() { sha "/proc/$(systemctl show link-shared -p MainPID --value)/exe"; }

[[ $(systemctl show link-shared -p DropInPaths --value) == "$override" ]]
[[ $(sha "$unit") == 1cdf5a5264b80e2f0ed607b97c74d06ea46ae3823fb80c9aeaa4efe5d8f705c3 ]]
[[ $(sha "$override") == e1a2e4abb4e1137e0afd532fed688890b4493a14a5ca41b8bb047042bd9cc4ef ]]
[[ $(sha /etc/link-personal/Caddyfile) == 26c54179fe3c825cb36018416f6df2bbc0063f463d9f0add117fed863aec0dc3 ]]
for service in link-proxy link-server link-pilot link-shared; do systemctl is-active --quiet "$service"; done
before=$(sha "$bin")
[[ $(running) == "$before" && ( $before == "$old" || $before == "$new" ) ]]
if [[ $1 == 017 ]]; then expected=$new; else expected=$old; fi
if [[ $before == "$expected" ]]; then echo "Already running $1"; exit 0; fi
if [[ $before == "$old" && ! -e $bin-015 ]]; then install -m 0755 -T "$bin" "$bin-015"; fi
[[ $(sha "$bin-015") == "$old" && $(sha "$bin-017") == "$new" ]]
for file in "$bin-015" "$bin-017"; do
    [[ -f $file && ! -L $file && $(stat -c '%u:%a' "$file") == '0:755' ]]
done

backup=$(mktemp -d /root/link-shared-before-"$1"-XXXXXXXX)
echo "Backup $backup"
cp -p "$unit" "$override" "$bin" "$backup/"
# Use SQLite's online backup API so committed WAL data is included.
python3 - "$backup" "$1" <<'PY'
import pathlib, sqlite3, sys
source = 'file:/var/lib/link-shared/account-pc.sqlite3?mode=ro'
with sqlite3.connect(source, uri=True) as live, sqlite3.connect(pathlib.Path(sys.argv[1])/'account-pc.sqlite3') as copy:
    live.backup(copy)
    if copy.execute('pragma integrity_check').fetchall() != [('ok',)]:
        sys.exit('Backup integrity failure')
    if sys.argv[2] == '017':
        tables = ['pc_installations','devices','controllers','registrations','members','commands','request_keys']
        counts = [copy.execute('select count(*) from '+t).fetchone()[0] for t in tables]
        if counts != [1,0,0,0,0,0,0]:
            sys.exit('The initial rollout snapshot has changed; check live registrations and commands')
print('SQLite backup integrity OK')
PY
[[ $(sha "$backup/link-server-account") == "$before" ]]

ready() {
    for n in {1..20}; do
        if systemctl is-active --quiet link-shared &&
            [[ $(running) == "$1" ]] &&
            [[ $(curl -s --max-time 2 -o /dev/null -w '%{http_code}' http://127.0.0.1:8789/healthz) == 204 ]]; then
            return 0
        fi
        sleep .5
    done
    return 1
}

stage=$(mktemp -d /usr/local/lib/link-shared/.swap-XXXXXXXX)
install -m 0755 -T "$bin-$1" "$stage/next"
install -m 0755 -T "$backup/link-server-account" "$stage/previous"
[[ $(sha "$stage/next") == "$expected" && $(sha "$stage/previous") == "$before" ]]
restore() {
    trap - EXIT
    echo 'Verification failed. Restoring previous executable only.' >&2
    mv -Tf "$stage/previous" "$bin"
    systemctl restart link-shared
    ready "$before"
    echo 'Previous executable is active.' >&2
    exit 1
}
trap restore EXIT
mv -Tf "$stage/next" "$bin"
systemctl restart link-shared
ready "$expected"
python3 - "$1" <<'PY'
import http.client, json, secrets, sys
key = secrets.token_hex(32)
for scheme, status in [('Bearer',401),('LinkSetup',200 if sys.argv[1]=='017' else 401)]:
    c = http.client.HTTPConnection('127.0.0.1',8789,timeout=5)
    c.request('GET','/v1/pc',headers={'X-Forwarded-For':'127.0.0.1','Authorization':scheme+' '+key})
    r = c.getresponse()
    if r.status != status:
        sys.exit('Unexpected PC status')
    state = json.load(r)
    if status == 200 and (state['device_id'] is not None or state['qr_active'] or state['claim_id'] is not None):
        sys.exit('Unexpected PC registration')
    c.close()
    print(scheme, status)
PY
ready "$expected"
trap - EXIT
unlink "$stage/previous"
rmdir "$stage"
systemctl show link-shared -p ActiveState -p MainPID -p ActiveEnterTimestamp -p NRestarts
echo "Running $1 $(running)"
