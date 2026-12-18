#!/usr/bin/env bash
# Run once with the old Lightsail /32 still applied. Never restore the old proxy on an open 443.
set -Eeuo pipefail
umask 077
[[ $EUID == 0 && $(uname -m) == x86_64 ]]
proxy=/etc/link-personal/Caddyfile
legacy=/etc/link-personal/legacy-routes.caddy
units=/etc/systemd/system
conf=/etc/link-shared
bin=/usr/local/lib/link-shared
override=$units/link-proxy.service.d/shared.conf
printf '%s  %s\n' \
  024114aa56774a646b083fd1987762587ea02f96790442d6dc97365541d7dc70 "$proxy" \
  52b1c0c918a2e1af45d73e2afe3041a88aa0fabc3ebffb2178ec00d65a824a2a "$units/link-proxy.service" \
  dd0c3908eeb3d7a94979bde6c06ce220a5b26b35f6cfb538b27dd1fb88d90881 "$units/link-proxy.service.d/pilot.conf" \
  35b972277f32a85435181fc77de4cf4141e30ae1b97d293864a2b28bb6ea4a0a /usr/local/lib/link-pilot/link-server \
  "$3" link-server | sha256sum -c -
[[ $2 =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/32$ && $3 =~ ^[a-f0-9]{64}$ ]]
[[ ! -e $conf && ! -e $legacy && ! -e $override && ! -e /var/lib/link-shared && ! -e $units/link-shared.service && ! -e $bin ]]
[[ -z $(ss -Hlt 'sport = :8789 or sport = :9445') ]]
[[ $(systemctl show -p DropInPaths --value link-proxy) == "$units/link-proxy.service.d/pilot.conf" ]]
for unit in link-server link-proxy link-pilot; do systemctl is-active --quiet "$unit"; done
set -a
source /etc/link-personal/address.env
source /etc/link-personal/test.env
set +a
[[ "$LINK_IP" == "$1" ]]
status() {
    curl --connect-to "$LINK_IP:443:127.0.0.1:443" --max-time 5 -s -o /dev/null -w '%{http_code}' \
        -H "X-Forwarded-For: ${office%/*}" "https://$LINK_IP$1"
}
office=$2
[[ $(status /healthz) == 204 && $(status /pilot/healthz) == 204 ]]
backup=$(mktemp -d /root/link-pre-shared-XXXXXXXX)
cp -p "$proxy" "$units/link-proxy.service" "$units/link-proxy.service.d/pilot.conf" "$backup/"
echo "Backup $backup"
install -d -m 0700 "$conf" "$conf/sessions"
openssl rand -hex 32 > "$conf/key"
{
    printf 'SHARED_LEGACY_NET=%s\nSHARED_KEY=%s\n' "$office" "$(cat "$conf/key")"
    for role in owner member one two three phone; do
        token=$(openssl rand -hex 32)
        client=$(openssl rand -hex 16)
        upper=$(echo "$role" | tr '[:lower:]' '[:upper:]')
        printf 'SHARED_%s_TOKEN=%s\nSHARED_%s_ID=%s\n' "$upper" "$token" "$upper" "$client"
        printf '{"role":"shared-test","test_client_id":"%s","test_token":"%s"}\n' "$client" "$token" > "$conf/sessions/$role.json"
    done
} > "$conf/shared.env"
sed -n '/^[[:space:]]*handle_path \/pilot\/\* {$/,/^[[:space:]]*reverse_proxy 127\.0\.0\.1:8787$/p' "$proxy" > "$conf/legacy.caddy"
grep -q '127.0.0.1:8787' "$conf/legacy.caddy"
grep -q '127.0.0.1:8788' "$conf/legacy.caddy"
awk '/^[ \t]*handle_path \/pilot\/\* \{$/ {skip=1;while ((getline rule < "routes.caddy") > 0) print rule}
    !skip {print}
    /^[ \t]*reverse_proxy 127\.0\.0\.1:8787$/ {skip=0}' "$proxy" > "$conf/Caddyfile"
printf '\n' >> "$conf/Caddyfile"
cat accounts.caddy >> "$conf/Caddyfile"
grep -Fq 'request delete' "$conf/Caddyfile"
grep -Fq 'remote_ip {$SHARED_LEGACY_NET}' "$conf/Caddyfile"
if grep -Eq '8787|8788' "$conf/Caddyfile"; then exit 1; fi
install -m 0644 "$conf/legacy.caddy" "$legacy"
/usr/local/bin/link-caddy adapt --config "$conf/Caddyfile" --envfile /etc/link-pilot/pilot.env --envfile "$conf/shared.env" >/dev/null
if ! id link-shared >/dev/null 2>&1; then useradd --system --no-create-home --shell /usr/sbin/nologin link-shared; fi
install -d -m 0755 "$bin"
install -m 0755 link-server "$bin/"
install -m 0644 link-shared.service "$units/"
cat > "$override" <<'UNIT'
[Service]
LoadCredential=shared.env:/etc/link-shared/shared.env
ExecStart=
ExecStart=/usr/local/bin/link-caddy run --config /etc/link-personal/Caddyfile --envfile %d/pilot.env --envfile %d/shared.env
UNIT
chmod 0644 "$override"
rollback() {
    trap - ERR
    set +e
    systemctl disable --now link-shared
    cp -p "$backup/Caddyfile" "$proxy"
    mv "$override" "$backup/shared.conf"
    systemctl daemon-reload
    systemctl restart link-proxy
    echo "Restored restricted proxy. Old services $(status /healthz) $(status /pilot/healthz)" >&2
    exit 1
}
trap rollback ERR
systemd-analyze verify "$units/link-shared.service" "$units/link-proxy.service"
systemctl daemon-reload
systemctl start link-shared
curl -fsS --retry 5 --retry-connrefused http://127.0.0.1:8789/healthz
for role in pc check-pc phone-pc; do
    curl -fsS -H 'X-Forwarded-For: 127.0.0.1' -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:8789/v1/pc/enroll > "$conf/sessions/$role.json"
    grep -Eq '"agent_token":"[a-f0-9]{64}"' "$conf/sessions/$role.json"
done
install -m 0644 "$conf/Caddyfile" "$proxy"
systemctl restart link-proxy
for attempt in {1..20}; do
    if [[ $(status /shared/healthz) == 204 ]]; then break; fi
    sleep 1
done
for old in / /healthz /v1/devices /pilot/healthz /pilot/v1/devices /docs/; do
    [[ $(status "$old") == 403 ]]
done
[[ $(status /shared/healthz) == 204 && $(status /shared/v1/devices) == 401 ]]
for blocked in /v1/pc/enroll /v1/first-pc /accounts/info /docs; do
    [[ $(status "/shared$blocked") == 404 ]]
done
systemctl enable link-shared
trap - ERR
echo 'Shared service healthy. Non-office legacy requests denied.'
