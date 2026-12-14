#!/usr/bin/env bash
# Dedicated Ubuntu 24.04 x86_64 test host only. Run from the staged files directory.
set -euo pipefail
umask 077
ip=${1:?Pass the Lightsail public IPv4 address}
[[ $EUID == 0 && $(uname -m) == x86_64 ]]
python3 -c 'import ipaddress, sys; sys.exit(not ipaddress.IPv4Address(sys.argv[1]).is_global)' "$ip"
test -s link-server && test -s Caddyfile || exit 1
conf=/etc/link-personal
install -d -m 0755 "$conf"
for user in link-proxy link-server; do
    if ! id "$user" >/dev/null 2>&1; then
        useradd --system --no-create-home --shell /usr/sbin/nologin "$user"
    fi
done

work=$(mktemp -d)
trap 'rm -f "$work/caddy" "$work/caddy.tar.gz"; rmdir "$work"' EXIT
curl -fsSL --retry 3 https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_linux_amd64.tar.gz -o "$work/caddy.tar.gz"
checksum=0e85544340290a16ce4bfb76fe7d65e9de1bf3a6e67f5ccfff30b30d27ea4c73e078077b7bf3e58ae60b6b12e44327705287059c775bca5782e8ee85ea7edd75
echo "$checksum  $work/caddy.tar.gz" | sha512sum -c -
tar -xzf "$work/caddy.tar.gz" -C "$work" caddy
install -m 0755 "$work/caddy" /usr/local/bin/link-caddy.new
install -m 0755 link-server /usr/local/bin/link-server.new
install -m 0644 Caddyfile "$conf/Caddyfile"
if [[ ! -f $conf/test.env ]]; then
    {
        echo "TEST_API_KEY=$(openssl rand -hex 32)"
        echo "TEST_ACCESS_TOKEN=$(openssl rand -hex 32)"
        echo "TEST_CLIENT_ID=$(openssl rand -hex 16)"
    } > "$conf/test.env.new"
    mv "$conf/test.env.new" "$conf/test.env"
fi
chmod 0600 "$conf/test.env"
export LINK_IP="$ip"
set -a
source "$conf/test.env"
set +a
: "${TEST_API_KEY:?}" "${TEST_ACCESS_TOKEN:?}" "${TEST_CLIENT_ID:?}"
/usr/local/bin/link-caddy.new adapt --config "$conf/Caddyfile" >/dev/null
printf '%s\n' "$TEST_API_KEY" > "$conf/key"
printf 'LINK_IP=%s\n' "$ip" > "$conf/address.env"
mv -f /usr/local/bin/link-caddy.new /usr/local/bin/link-caddy
mv -f /usr/local/bin/link-server.new /usr/local/bin/link-server

cat > /etc/systemd/system/link-proxy.service <<'UNIT'
[Unit]
Description=Link personal HTTPS and private mock account
After=network-online.target
Wants=network-online.target

[Service]
User=link-proxy
StateDirectory=link-proxy
StateDirectoryMode=0700
Environment=XDG_DATA_HOME=/var/lib/link-proxy
Environment=XDG_CONFIG_HOME=/var/lib/link-proxy
EnvironmentFile=/etc/link-personal/address.env
EnvironmentFile=/etc/link-personal/test.env
ExecStart=/usr/local/bin/link-caddy run --config /etc/link-personal/Caddyfile
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/link-server.service <<'UNIT'
[Unit]
Description=Link personal simulator server
After=link-proxy.service
Wants=link-proxy.service

[Service]
User=link-server
StateDirectory=link-server
StateDirectoryMode=0700
Environment=LINK_MODE=account
Environment=LINK_BIND=127.0.0.1
Environment=LINK_TRUST_PROXY=1
Environment=LINK_SERVER_DB=/var/lib/link-server/server.sqlite3
Environment=LINK_ACCOUNT_URL=https://localhost:9443/accounts/info
LoadCredential=key:/etc/link-personal/key
LoadCredential=ca:/var/lib/link-proxy/caddy/pki/authorities/local/root.crt
Environment=LINK_API_KEY_FILE=%d/key
Environment=LINK_ACCOUNT_CA=%d/ca
ExecStart=/usr/local/bin/link-server
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
UNIT
chmod 0644 /etc/systemd/system/link-{proxy,server}.service
systemctl daemon-reload
systemctl enable link-proxy link-server
systemctl restart link-proxy
ca=/var/lib/link-proxy/caddy/pki/authorities/local/root.crt
for attempt in {1..30}; do
    if [[ -s $ca ]] && [[ $(curl -s --cacert "$ca" -o /dev/null -w '%{http_code}' https://localhost:9443/accounts/info) == 401 ]]; then
        systemctl restart link-server
        curl -fsS --retry 10 --retry-connrefused http://127.0.0.1:8787/healthz
        exit 0
    fi
    sleep 1
done
echo 'Private mock account not ready. Check link-proxy.service.' >&2
exit 1
