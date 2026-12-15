#!/usr/bin/env bash
# Called only from the pinned test host's SSH session. All test files live on tmpfs.
set -euo pipefail
cd -- "$(dirname -- "$0")"
dir=$PWD
[[ $dir =~ ^/run/link-phone-([a-f0-9]{32})$ && $EUID == 0 ]]
name=$(basename "$dir")
drop=/run/systemd/system/link-proxy.service.d/90-phone.conf
override="[Service]
BindReadOnlyPaths=$dir/Caddyfile:/etc/link-personal/Caddyfile"

ip=$(sed -n 's/^LINK_IP=//p' /etc/link-personal/address.env)
[[ $ip =~ ^[0-9.]+$ ]]
healthy() {
    for attempt in {1..12}; do
        if [[ $(curl -sS --noproxy '*' --connect-to "$ip:443:127.0.0.1:443" --max-time 2 -o /dev/null -w '%{http_code}' "https://$ip/healthz") == 204 ]]; then
            return 0
        fi
        sleep 1
    done
    return 1
}

case "$1" in
    install)
        [[ ! -e $drop ]]
        listeners=$(ss -H -ltn "sport = :8791")
        [[ -z $listeners ]]
        echo "$2  /etc/link-personal/Caddyfile" | sha256sum --check --status -
        systemctl is-active --quiet link-proxy
        systemd-run --quiet --collect --unit="$name-restore" --on-active=10min \
            /bin/bash "$dir/proxy.sh" restore
        systemctl is-active --quiet "$name-restore.timer"
        install -d -m 0755 "$(dirname "$drop")"
        (set -o noclobber; printf '%s\n' "$override" > "$drop")
        systemctl daemon-reload
        systemctl restart link-proxy
        healthy
        ;;
    restore)
        systemctl stop "$name.service" 2>/dev/null || true
        if [[ -e $drop ]]; then
            [[ $(cat "$drop") == "$override" ]]
            unlink "$drop"
            systemctl daemon-reload
            systemctl restart link-proxy
        fi
        healthy
        systemctl stop "$name-restore.timer" 2>/dev/null || true
        for file in direct.py Caddyfile phone.html phone.js common.js style.css proxy.sh; do
            if [[ -f $file ]]; then unlink "$file"; fi
        done
        rmdir "$dir"
        ;;
    *) exit 1 ;;
esac
