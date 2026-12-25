"""Seoul rehearsal only. Keep the original registry and password verifier inside the host."""
import json
import os
from pathlib import Path
import pwd
import secrets
import shutil
import subprocess
import tempfile
import threading
import socket
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

from admin_web import migrate
from check_admin import (ADMIN_PORT, APP_PORT, HERE, LIVE, compare, reader, ready,
                         request, require, sha, snapshot)

PREVIOUS = Path('/usr/local/lib/link-shared/link-server-admin-023')
LOGIN = 'dcd1ed9aafac6158f9c5d4548ddaaf0df8cae05628e9af3e6596195c58d25cd0'
REGISTRY = Path('/etc/link-admin-read/readers.json')


def check_proxy(root):
    # Exercise the default 443 authority, without touching the real certificate, proxy or network.
    class Probe(BaseHTTPRequestHandler):
        def do_GET(self):
            matches = (self.headers.get_all('X-Link-Admin-IP') == ['127.0.0.1']
                       and self.headers.get_all('X-Link-Admin-Origin') == ['https://127.0.0.1']
                       and self.headers['Host'] == '127.0.0.1:18790'
                       and not self.headers.get('Forwarded')
                       and self.path in ('/canonical','/','/admin.js','/login','/admins'))
            self.send_response(204 if matches else 400)
            self.end_headers()

        def log_message(self, *args):
            pass

    conf = root / 'Caddyfile'
    ca = root / 'probe.pem'
    subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1',
                    '-addext','subjectAltName=IP:127.0.0.1','-keyout','probe.key','-out',str(ca)],
                   cwd=root, stderr=subprocess.DEVNULL, check=True)
    conf.write_text("""{
    admin off
    auto_https off
    skip_install_trust
    persist_config off
    default_sni 127.0.0.1
}
https://127.0.0.1 {
    bind 127.0.0.1
    tls probe.pem probe.key
    route {
""" + (HERE / 'admin-web.caddy').read_text() + """
        respond 404
    }
}
""")
    env = dict(XDG_DATA_HOME=str(root), XDG_CONFIG_HOME=str(root), HOME=str(root),
               ADMIN_HOST='127.0.0.1', ADMIN_OFFICE='127.0.0.1', ADMIN_DEPLOYMENT='192.0.2.1')
    with HTTPServer(('127.0.0.1', ADMIN_PORT), Probe) as server, subprocess.Popen(
            ['/usr/local/bin/link-caddy','run','--config',str(conf)], env=env, cwd=root,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as child:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            for _ in range(60):
                require(child.poll() is None, 'isolated Caddy exited')
                with socket.socket() as probe:
                    if probe.connect_ex(('127.0.0.1',443)) == 0:
                        break
                time.sleep(.1)
            for peer, status in [('127.0.0.1', b'204'), ('127.0.0.2', b'403')]:
                for path in ['/admin','/admin/','/admin/admin.js','/admin/login','/admin/admins']:
                    result = subprocess.check_output(['curl','--max-time','5','--retry','3','--retry-connrefused',
                        '--noproxy','*','--cacert',str(ca),'--interface',peer,'-sS','-w','%{http_code}',
                        '-H','X-Link-Admin-IP: 127.0.0.1','-H','X-Forwarded-For: 127.0.0.1',
                        '-H','Forwarded: for=127.0.0.1','https://127.0.0.1'+path])
                    require(result == status, 'unexpected proxy response ' + path)
        finally:
            child.terminate()
            child.wait(timeout=5)
            server.shutdown()
            thread.join()
    print('PASS isolated 443, canonical path, prefix stripping, upstream headers and denied peer')


def rehearse():
    require(os.geteuid() == 0 and sha(PREVIOUS) == LOGIN, 'expected Seoul login build')
    require(os.readlink('/proc/self/ns/net') != os.readlink('/proc/1/ns/net'), 'unshare --net required')
    subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    require(subprocess.check_output(['ip', '-o', 'link']).count(b'\n') == 1, 'loopback only')
    require(shutil.disk_usage(LIVE.parent).free > 1024**3, 'insufficient headroom')
    user = pwd.getpwnam('link-shared')
    uid, gid = user.pw_uid, user.pw_gid
    os.umask(0o077)
    grants = json.loads(REGISTRY.read_bytes())
    require(len(grants) == 1, 'review current grants')
    with tempfile.TemporaryDirectory(prefix='link-web-check-', dir='/var/tmp') as tmp:
        root = Path(tmp)
        os.chown(root, 0, gid)
        root.chmod(0o750)
        data = root / 'data'
        data.mkdir()
        os.chown(data, uid, gid)
        candidate = root / 'link-server'
        shutil.copyfile(HERE / 'link-server', candidate)
        candidate.chmod(0o755)
        require(sha(candidate) == sha(HERE / 'link-server'), 'candidate mismatch')
        key, alias, api, config = [root / file for file in ['web.key','alias.key','api.key','web.json']]
        config.write_text(json.dumps(dict(origin='https://127.0.0.1', addresses=['127.0.0.1'], key_file=str(key))))
        for item in [key, alias, api, config]:
            if item != config:
                item.write_text(secrets.token_hex(32))
            os.chown(item, 0, gid)
            item.chmod(0o640)
        baseline, clone = root / 'baseline.db', data / 'copy.db'
        snapshot(LIVE, baseline)
        snapshot(baseline, clone)
        os.chown(clone, uid, gid)
        destination = data / 'copy.db.admin-web'
        source = Path(str(LIVE) + '.admin-access')
        grant = grants[0]['grant_id']
        for _ in range(2):
            migrate(source, REGISTRY, config, grant, destination)
        with reader(destination) as web, reader(source) as old:
            current = old.execute('SELECT salt,verifier,failures,blocked_until_ms FROM admin_passwords WHERE grant_id=?',
                                  (grant,)).fetchone()
            require(current and web.execute("""SELECT salt,verifier,failures,blocked FROM admins
                    WHERE id=? AND role='viewer' AND designated=1 AND session IS NULL AND factor IS NULL""",
                    (grant,)).fetchall() == [current], 'migration mismatch')
            require(web.execute('SELECT count(*) FROM admins').fetchone() == (1,), 'extra identities')
        os.chown(destination, uid, gid)
        base = dict(LINK_MODE='shared-pc', LINK_GAME_START='1', LINK_BIND='127.0.0.1',
                    LINK_PORT=str(APP_PORT), LINK_SERVER_DB=str(clone), LINK_API_KEY_FILE=str(api),
                    LINK_ACCOUNT_URL='https://127.0.0.1:1/v2/accounts/info', LINK_TRUST_PROXY='1')
        enabled = dict(LINK_ADMIN_MODE='seoul-web', LINK_ADMIN_PORT=str(ADMIN_PORT),
                       LINK_ADMIN_WEB_CONFIG=str(config), LINK_ADMIN_ALIAS_KEY_FILE=str(alias))
        development = enabled | dict(LINK_ADMIN_WEB_POLICY='development')
        for binary, options in [(PREVIOUS, {}), (candidate, enabled), (candidate, development),
                                (candidate, {}), (PREVIOUS, {})]:
            with subprocess.Popen([binary], env=base | options, cwd=data, user=uid, group=gid,
                                  extra_groups=[], stdout=subprocess.DEVNULL) as child:
                try:
                    ready(child)
                    if options:
                        html = request(ADMIN_PORT, '/', 200)
                        minimum = 8 if options == development else 12
                        require(b'id="otp"' in html and f'data-password-min="{minimum}"'.encode() in html,
                                'web login policy')
                        request(ADMIN_PORT, '/', 403, headers={'X-Link-Admin-IP':'127.0.0.1',
                                                               'X-Link-Admin-Origin':'https://127.0.0.1'})
                        for path in ['/accounts', '/devices', '/admins', '/audit', '/access-rules', '/session']:
                            request(ADMIN_PORT, path, 401)
                    else:
                        try:
                            request(ADMIN_PORT, '/', 200)
                        except ConnectionRefusedError:
                            pass
                        else:
                            raise SystemExit('admin still listening')
                finally:
                    child.terminate()
                    child.wait(timeout=5)
            compare(baseline, clone)
        print('PASS current grant only, no session, bootstrap closed, login -> web -> development -> disabled -> login')
        check_proxy(root)


if __name__ == '__main__':
    rehearse()
