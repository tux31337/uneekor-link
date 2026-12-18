#!/usr/bin/env bash
# Only run inside the transient, unprivileged unit created by seoul.mjs.
set -euo pipefail
umask 077
[[ $PWD == /run/link-015-* && $PWD == "$RUNTIME_DIRECTORY" && $EUID != 0 ]]
[[ $QA_PORT =~ ^[0-9]+$ && -r "$CREDENTIALS_DIRECTORY/key" ]]
export LINK_MODE=shared-pc LINK_WINDOW_CONTROLS_ONLY=1 LINK_BIND=127.0.0.1 LINK_PORT=0
export LINK_SERVER_DB=:memory: LINK_TRUST_PROXY=1 LINK_API_KEY_FILE="$CREDENTIALS_DIRECTORY/key"
export LINK_ACCOUNT_URL=https://api-v2.golfsvc.com/v2/accounts/info
export XDG_DATA_HOME=$PWD XDG_CONFIG_HOME=$PWD
bin=/usr/local/lib/link-shared/link-server-account
[[ $(sha256sum "$bin" | cut -d' ' -f1) == "$QA_BUILD" ]]
"$bin" > listening &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
for n in {1..50}; do
    port=$(sed -n 's|^Link server listening on http://127\.0\.0\.1:\([0-9]*\)$|\1|p' listening)
    [[ -z $port ]] || break
    sleep .1
done
[[ -n $port ]]

# Run a separate TLS listener accessible via SSH only. No changes to the public proxy or host trust.
cat > Caddyfile <<EOF
{
    admin off
    persist_config off
    skip_install_trust
    auto_https off
}
https://127.0.0.1:$QA_PORT {
    bind 127.0.0.1
    tls cert.pem cert.key
    reverse_proxy 127.0.0.1:$port
}
EOF
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Link QA 015' \
    -addext 'basicConstraints=critical,CA:TRUE' -keyout ca.key -out ca.pem 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj '/CN=localhost' -keyout cert.key -out cert.csr 2>/dev/null
printf 'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n' > ext
openssl x509 -req -in cert.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 1 \
    -extfile ext -out cert.pem 2>/dev/null
rm -- ca.key
/usr/local/bin/link-caddy run --config Caddyfile >proxy.log 2>&1 &
proxy=$!
for n in {1..50}; do
    kill -0 "$server" "$proxy"
    if curl --cacert ca.pem --max-time 2 -fs "https://127.0.0.1:$QA_PORT/healthz" -o /dev/null; then
        cat ca.pem
        wait -n "$server" "$proxy"
        exit 1
    fi
    sleep .1
done
exit 1
