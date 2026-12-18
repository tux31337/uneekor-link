#!/usr/bin/env bash
# Run on the Seoul host. Only the shared service changes. No keys in arguments or output.
set -Eeuo pipefail
umask 077
[[ $EUID == 0 && $# == 1 ]]
service=link-shared
unit=/etc/systemd/system/link-shared.service
override=$unit.d/015-account.conf
dir=/etc/link-shared
bin=/usr/local/lib/link-shared/link-server-account
here=$(cd "$(dirname "$0")" && pwd)
exec 9>/run/lock/link-shared-account.lock
flock -n 9

ready() {
    for attempt in {1..15}; do
        if systemctl is-active --quiet "$service" && curl -fs --max-time 2 http://127.0.0.1:8789/healthz -o /dev/null; then
            return 0
        fi
        sleep 1
    done
    return 1
}

trial() {
    cmp -s "$here/account.conf" "$override" || return 1
    mv "$override" "$(mktemp "$dir/015-account.disabled.XXXXXXXX")"
    systemctl daemon-reload
    systemctl restart "$service"
    ready
}

if [[ $1 == trial ]]; then
    trial
    echo "Trial restored. Both databases retained."
    exit 0
fi
[[ $1 == account && ! -e $override && -z $(systemctl show -p DropInPaths --value "$service") ]]
printf '%s  %s\n' \
    1cdf5a5264b80e2f0ed607b97c74d06ea46ae3823fb80c9aeaa4efe5d8f705c3 "$unit" \
    26c54179fe3c825cb36018416f6df2bbc0063f463d9f0add117fed863aec0dc3 /etc/link-personal/Caddyfile \
    ed254bf7372e47cb8cca62eeacc6dbb37afdb7efa5771569836fcedd0e820ad6 /usr/local/lib/link-shared/link-server | sha256sum -c -
[[ -x $bin && -s $dir/account.key && $(stat -c '%u:%a' "$dir/account.key") == 0:600 ]]
ready

# Keep the original trial database untouched. Reuse only the unclaimed installation on this PC.
installation() {
    python3 - "$1" <<'PY'
import hashlib, json, os, pathlib, pwd, sqlite3, sys
folder = pathlib.Path('/var/lib/link-shared')
token = json.loads(pathlib.Path('/etc/link-shared/sessions/phone-pc.json').read_bytes())['agent_token']
digest = hashlib.sha256(token.encode('ascii')).digest()
del token
# SQLite journals must be owned by the service user.
user = pwd.getpwnam('link-shared')
os.setgroups([])
os.setgid(user.pw_gid)
os.setuid(user.pw_uid)
with sqlite3.connect(f'file:{folder}/shared-pc.sqlite3?mode=ro', uri=True) as old:
    if old.execute('SELECT device_id FROM pc_installations WHERE token_hash=?', (digest,)).fetchone() != (None,):
        sys.exit('Trial installation is missing or has an owner')
if sys.argv[1] == 'activate':
    with sqlite3.connect(f'file:{folder}/account-pc.sqlite3?mode=rw', uri=True) as db:
        if db.execute('SELECT 1 FROM pc_installations WHERE token_hash<>? LIMIT 1', (digest,)).fetchone():
            sys.exit('Unexpected account installation')
        db.execute('INSERT OR IGNORE INTO pc_installations(token_hash) VALUES(?)', (digest,))
PY
}

installation check
install -d -m 0755 "$unit.d"
install -m 0644 "$here/account.conf" "$override"
trap 'trap - ERR; trial; echo "Account activation failed. Restored the trial." >&2; exit 1' ERR
systemctl daemon-reload
systemctl restart "$service"
ready
installation activate
ready
trap - ERR
echo "Account verification active. Trial logins suspended."
