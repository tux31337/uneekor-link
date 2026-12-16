#!/usr/bin/env bash
# Stage the dedicated Ubuntu 24.04 x86_64 services. Never start or switch services here.
set -euo pipefail
umask 077
domain=${1:?Pass the dedicated test DNS name}
[[ $EUID == 0 && $(uname -m) == x86_64 ]]
conf=/etc/link-first-pc
bin=/usr/local/lib/link-first-pc
units=(link-first-pc-proxy.service link-first-pc.service)

if systemctl is-active --quiet "${units[@]}"; then
    echo 'Stop the first PC services before replacing their files.' >&2
    exit 1
fi
for file in link-server Caddyfile make-mock.py "${units[@]}"; do
    test -s "$file"
done
sha512sum -c caddy.sha512
read -r _ archive < caddy.sha512
work=$(mktemp -d)
trap 'rm -f "$work/caddy"; rmdir "$work"' EXIT
tar -xzf "$archive" -C "$work" caddy
install -d -m 0755 "$conf" "$bin"
if [[ ! -e $conf/mock ]]; then
    test ! -e /var/lib/link-first-pc/first-pc.sqlite3
    python3 make-mock.py "$domain" "$conf/mock"
fi
mock=$conf/mock/mock.env
grep -Fxq "LINK_DOMAIN=$domain" "$mock"
grep '^MOCK_API_KEY=' "$mock" | cut -d= -f2 | cmp -s - "$conf/mock/key"
# The adapted JSON contains the mock logins.
XDG_CONFIG_HOME="$work" "$work/caddy" adapt --config Caddyfile --envfile "$mock" >/dev/null
for user in link-first-pc-proxy link-first-pc; do
    if ! id "$user" >/dev/null 2>&1; then
        useradd --system --no-create-home --shell /usr/sbin/nologin "$user"
    fi
done
install -m 0755 "$work/caddy" link-server "$bin/"
install -m 0644 Caddyfile "$conf/"
install -m 0644 "${units[@]}" /etc/systemd/system/
systemd-analyze verify /etc/systemd/system/link-first-pc{,-proxy}.service
systemctl daemon-reload
echo 'Staged only. Check DNS, ingress, backups and port ownership before starting.'
