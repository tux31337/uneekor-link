#!/usr/bin/env bash
# Add /pilot to the verified personal test host. Leave the account service, its DB and ingress rules intact.
set -euo pipefail
umask 077
[[ $EUID == 0 && $(uname -m) == x86_64 ]]
proxy=/etc/link-personal/Caddyfile
units=/etc/systemd/system
conf=/etc/link-pilot
override=$units/link-proxy.service.d/pilot.conf
printf '%s  %s\n' \
    d372c5f4c7699535f2274b92ae9e4622b4fffaa87ad6996d2f3d5bfd019fc5be "$proxy" \
    52b1c0c918a2e1af45d73e2afe3041a88aa0fabc3ebffb2178ec00d65a824a2a "$units/link-proxy.service" \
    d51d849e73834e164f39b533ac4cc6a16786553db2a568b14cf5265f91ca6692 /usr/local/bin/link-server \
    35b972277f32a85435181fc77de4cf4141e30ae1b97d293864a2b28bb6ea4a0a link-server | sha256sum -c -
systemctl is-active --quiet link-server
systemctl is-active --quiet link-proxy
[[ ! -e $conf && ! -e $override && ! -e /var/lib/link-pilot && ! -e $units/link-pilot.service && ! -e /usr/local/lib/link-pilot ]]
[[ -z $(ss -Hlt 'sport = :8788 or sport = :9444') ]]
[[ -z $(systemctl show -p DropInPaths --value link-proxy) ]]
set -a
source /etc/link-personal/address.env
source /etc/link-personal/test.env
set +a
[[ "$LINK_IP" == "${1:?expected verified public IP}" ]]
status() {
    curl --connect-to "$LINK_IP:443:127.0.0.1:443" --max-time 5 -s -o /dev/null -w '%{http_code}' "https://$LINK_IP$1"
}
[[ $(status /healthz) == 204 && $(status /v1/devices) == 401 ]]
backup=$(mktemp -d /root/link-pre-pilot-XXXXXXXX)
cp -p "$proxy" "$units/link-proxy.service" "$backup/"
echo "Proxy backup: $backup"
install -d -m 0700 "$conf"
openssl rand -hex 32 > "$conf/key"
{
    printf 'PILOT_KEY=%s\n' "$(cat "$conf/key")"
    for role in PILOT_PC PILOT_APP CHECK_PC CHECK_APP; do
        printf '%s_TOKEN=%s\n%s_ID=%s\n' "$role" "$(openssl rand -hex 32)" "$role" "$(openssl rand -hex 16)"
    done
} > "$conf/pilot.env"
# Never write the expanded Caddy configuration (it contains private test logins).
awk '/^\tadmin off$/ { print; print "\tlog default {\n\t\tformat filter {\n\t\t\trequest delete\n\t\t}\n\t}"; next }
     /^\treverse_proxy 127\.0\.0\.1:8787$/ { while ((getline rule < "routes.caddy") > 0) print "\t" rule }
     { print }' "$proxy" > "$conf/Caddyfile"
printf '\n' >> "$conf/Caddyfile"
cat accounts.caddy >> "$conf/Caddyfile"
grep -Fq 'handle_path /pilot/*' "$conf/Caddyfile"
grep -Fq 'request delete' "$conf/Caddyfile"
/usr/local/bin/link-caddy adapt --config "$conf/Caddyfile" --envfile "$conf/pilot.env" >/dev/null
if ! id link-pilot >/dev/null 2>&1; then useradd --system --no-create-home --shell /usr/sbin/nologin link-pilot; fi
install -d -m 0755 /usr/local/lib/link-pilot "$units/link-proxy.service.d"
install -m 0755 link-server /usr/local/lib/link-pilot/link-server
install -m 0644 link-pilot.service "$units/"
cat > "$override" <<'UNIT'
[Service]
LoadCredential=pilot.env:/etc/link-pilot/pilot.env
ExecStart=
ExecStart=/usr/local/bin/link-caddy run --config /etc/link-personal/Caddyfile --envfile %d/pilot.env
UNIT
chmod 0644 "$override"
rollback() {
    set +e
    systemctl disable --now link-pilot
    cp -p "$backup/Caddyfile" "$proxy"
    mv "$override" "$backup/pilot.conf"
    systemctl daemon-reload
    systemctl restart link-proxy
    echo "Rolled back. Original HTTPS health: $(status /healthz)" >&2
}
trap rollback ERR
systemd-analyze verify "$units/link-pilot.service" "$units/link-proxy.service"
systemctl daemon-reload
systemctl start link-pilot
curl -fsS --retry 6 --retry-connrefused http://127.0.0.1:8788/healthz
install -m 0644 "$conf/Caddyfile" "$proxy"
systemctl restart link-proxy
for attempt in {1..20}; do
    if [[ $(status /healthz) == 204 && $(status /pilot/healthz) == 204 ]]; then break; fi
    sleep 1
done
[[ $(status /healthz) == 204 && $(status /v1/devices) == 401 ]]
[[ $(status /pilot/healthz) == 204 && $(status /pilot/v1/devices) == 401 ]]
[[ $(status /pilot/docs/) == 404 && $(status /pilot/accounts/info) == 404 ]]
systemctl enable link-pilot
trap - ERR
echo 'Account and pilot HTTPS checks passed'
