"""Render a private Caddyfile for the existing Seoul HTTPS site. Never edit live files."""
import ipaddress
import json
from pathlib import Path
import re
import subprocess
import sys

from check_admin import HERE, require, sha

PROXY = Path('/etc/link-personal/Caddyfile')
PRIOR = '87c2c81ab056e25f39c8d5fd37b38384caaddf51186aacd83cbc087a0bc6685f'
HOST = '54.180.163.150'


def render(deployment):
    require(sha(PROXY) == PRIOR, 'review current proxy')
    require(sha(PROXY.with_name('legacy-routes.caddy')) ==
            'b0e26c1599dc03b25b1f95a124e463fee51c5feca89ae501d7ea4ef28c4ae4a2', 'review legacy routes')
    require(f'LINK_IP={HOST}' in Path('/etc/link-personal/address.env').read_text().splitlines(),
            'review current IP')
    offices = re.findall(r'^SHARED_LEGACY_NET=([0-9.]+)/32$', Path('/etc/link-shared/shared.env').read_text(), re.M)
    require(len(offices) == 1, 'expected office /32')
    addresses = [offices[0], deployment]
    require(len(set(addresses)) == 2 and all(str(ipaddress.IPv4Address(ip)) == ip and
            ipaddress.IPv4Address(ip).is_global for ip in addresses), 'invalid management addresses')
    fragment = (HERE / 'admin-web.caddy').read_text().replace('{$ADMIN_HOST}', HOST)
    fragment = fragment.replace('{$ADMIN_OFFICE}', addresses[0]).replace('{$ADMIN_DEPLOYMENT}', addresses[1])
    require('{$' not in fragment, 'missing proxy setting')
    routes = PROXY.read_text()
    marker = '        handle_path /shared/* {'
    require(routes.count(marker) == 1, 'shared route missing')
    inserted = ''.join('        ' + line + '\n' for line in fragment.splitlines())
    candidate = HERE / 'Caddyfile.web'
    candidate.write_text(routes.replace(marker, inserted + marker))
    # Adapt with the service's exact environment. Its expanded JSON contains secrets.
    command = ['/usr/local/bin/link-caddy', 'adapt', '--adapter', 'caddyfile', '--config', str(candidate)]
    for path in ['/etc/link-personal/address.env', '/etc/link-personal/test.env',
                 '/run/credentials/link-proxy.service/pilot.env', '/run/credentials/link-proxy.service/shared.env']:
        command += ['--envfile', path]
    result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    require(result.returncode == 0, 'Caddy adaptation failed')
    adapted = json.loads(result.stdout)
    require(len(adapted['apps']['http']['servers']) >= 1 and result.stdout.count(b'127.0.0.1:18790') == 2,
            'review admin upstream')
    config = dict(origin='https://' + HOST, addresses=addresses, key_file='/etc/link-admin-read/web.key')
    (HERE / 'web.json').write_text(json.dumps(config))
    print('PASS candidate adapted, previous routes retained, explicit host and two /32s')


if __name__ == '__main__':
    render(sys.stdin.readline().strip())
