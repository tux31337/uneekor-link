"""Run with unshare --net on the Seoul host. Never serve or export the live DB."""
from contextlib import closing
import hashlib
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import pwd
import secrets
import shutil
import sqlite3
import subprocess
import tempfile
import time

from admin_readers import change, require

HERE = Path(__file__).resolve().parent
LIVE = Path('/var/lib/link-shared/account-pc.sqlite3')
PREVIOUS = Path('/usr/local/lib/link-shared/link-server-account')
V7 = 'f699b0034ff3100cdb405b5887474c8c13dcbeefab6a1e25a69b4927b100beed'
ADMIN_PORT = 18790
APP_PORT = 8789


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def reader(path):
    return closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True))


def integrity(db):
    require(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)], 'integrity')
    require(not db.execute('PRAGMA foreign_key_check').fetchall(), 'foreign keys')


def snapshot(source, destination, *, switching=False):
    require(not destination.exists(), 'fresh destination required')
    with reader(source) as src, closing(sqlite3.connect(destination)) as copy:
        src.backup(copy)
        integrity(copy)
        require(not copy.execute("""SELECT 1 FROM commands WHERE json_extract(data,'$.state')
                                    IN ('accepted','delivered','running') LIMIT 1""").fetchone(),
                'wait for active commands')
        if switching:
            now = int(time.time() * 1000)
            require(not copy.execute("""SELECT 1 FROM commands WHERE
                                        json_extract(data,'$.updated_at_ms') >= ? LIMIT 1""",
                                     (now - 120_000,)).fetchone(), 'recent command')
            require(not copy.execute('SELECT 1 FROM controller_challenges WHERE expires_ms > ?',
                                     (now,)).fetchone(), 'active controller challenge')
            if copy.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_fences'").fetchone():
                require(not copy.execute('SELECT 1 FROM agent_fences WHERE until_ms > ?',
                                         (now,)).fetchone(), 'active agent replacement')


def compare(before, after):
    with reader(before) as original, reader(after) as current:
        integrity(current)
        counts = {}
        for table, in original.execute("SELECT name FROM sqlite_master WHERE type='table'"):
            require(table.replace('_', '').isalnum(), 'unexpected table')
            query = f'SELECT * FROM "{table}" ORDER BY rowid'
            rows = original.execute(query).fetchall()
            require(rows == current.execute(query).fetchall(), 'changed ' + table)
            counts[table] = len(rows)
        print('Verified all rows', counts, flush=True)


def verify_live(before):
    # Sessions can update timestamps between startup and this check.
    with reader(before) as original, reader(LIVE) as current:
        current.execute('BEGIN')
        integrity(current)
        for table, columns in {
            'registrations': '*', 'shared_installations': '*', 'members': '*',
            'controller_accounts': 'owner', 'controllers': 'id,owner,token_hash',
            'devices': 'id,owner,is_launcher', 'commands': '*', 'request_keys': '*',
        }.items():
            query = f'SELECT {columns} FROM {table}'
            require(set(original.execute(query)) <= set(current.execute(query)), 'changed ' + table)


def request(port, path, expected, key=None, method='GET', headers=None, body=None):
    headers = dict(headers or {})
    if key:
        headers['Authorization'] = 'LinkAdmin ' + key
    with closing(HTTPConnection('127.0.0.1', port, timeout=3)) as conn:
        if body:
            headers['Content-Type'] = 'application/json'
        conn.request(method, path, body=json.dumps(body) if body else None, headers=headers)
        res = conn.getresponse()
        require(res.status == expected, f'{method} {path} expected {expected} got {res.status}')
        if port == ADMIN_PORT:
            require(res.getheader('cache-control') == 'no-store', 'cacheable admin response')
        return res.read()


def ready(child):
    for _ in range(80):
        require(child.poll() is None, 'clone terminated')
        try:
            request(APP_PORT, '/healthz', 204)
            return
        except ConnectionRefusedError:
            time.sleep(0.1)
    raise SystemExit('clone startup timed out')


def probe_registry(registry, gid, api):
    def apply(action, who, key=None):
        digest = hashlib.sha256(key.encode()).hexdigest() if key else None
        change(registry, gid, api, action, who, digest)

    def deny(action, who, key):
        before = sha(registry / 'readers.json')
        try:
            apply(action, who, key)
        except SystemExit:
            require(sha(registry / 'readers.json') == before, 'invalid edit changed readers')
            return
        raise SystemExit('unexpected registry change')

    def check(key, code):
        request(ADMIN_PORT, '/devices', code, key)

    a, b, c = (secrets.token_hex(32) for _ in range(3))
    check(a, 401)
    apply('invite', 'qa-01', a)
    apply('invite', 'dev-01', b)
    deny('invite', 'qa-01', c)
    deny('invite', 'qa-02', a)
    deny('invite', 'qa-02', api.read_text())
    deny('invite', 'qa-02', (registry / 'alias.key').read_text())
    deny('reset', 'missing', c)
    deny('invite', '../qa-02', c)
    def activate(name, code):
        body = dict(name=name, invitation=code, password=secrets.token_hex(6))
        request(ADMIN_PORT, '/login', 401, method='POST', body=body | dict(password=body['password'][1:]))
        session = json.loads(request(ADMIN_PORT, '/login', 200, method='POST', body=body))['session']
        request(ADMIN_PORT, '/login', 401, method='POST', body=body)
        check(session, 200)
        del body['invitation']
        return json.loads(request(ADMIN_PORT, '/login', 200, method='POST', body=body))['session']
    check(a, 401)
    a, b = activate('qa-01', a), activate('dev-01', b)
    check(a, 200)
    check(b, 200)
    apply('reset', 'qa-01', c)
    check(a, 401)
    c = activate('qa-01', c)
    check(c, 200)
    apply('revoke', 'qa-01')
    check(c, 401)
    check(b, 200)
    page = request(ADMIN_PORT, '/', 200)
    require(b'data-environment="seoul-dev"' in page and b'/virtual-pc.js' not in page, 'wrong UI')
    request(ADMIN_PORT, '/', 403, headers={'Host': 'example.invalid'})
    request(ADMIN_PORT, '/devices', 401, headers={'X-Forwarded-For': '127.0.0.1'})
    for path in ['/accounts', '/devices', '/attempts', '/system']:
        request(ADMIN_PORT, path, 401)
        request(ADMIN_PORT, path, 405, b, 'POST')
        data = json.loads(request(ADMIN_PORT, path, 200, b))
        if path == '/system':
            require(data['environment'] == 'seoul-dev' and data['game_start']
                    and not data['mock_otp'] and not data['paused'] and not data['dropped']
                    and data['health_http'] == 204 and data['trend'] is not None, 'system health')
    for path in ['/readers', '/resets', '/deployments', '/virtual-pc']:
        request(ADMIN_PORT, path, 404, b, 'POST')
    apply('revoke', 'dev-01')
    check(b, 401)
    request(APP_PORT, '/healthz', 204)
    print('PASS root registry, rotation, per-reader and full revocation, read-only routes', flush=True)


def rehearse(candidate):
    require(os.geteuid() == 0 and sha(PREVIOUS) == V7, 'expected Seoul v7')
    require(os.readlink('/proc/self/ns/net') != os.readlink('/proc/1/ns/net'), 'unshare --net required')
    subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    require(subprocess.check_output(['ip', '-o', 'link']).count(b'\n') == 1, 'loopback only')
    require(shutil.disk_usage(LIVE.parent).free > 1024**3, 'insufficient headroom')
    user = pwd.getpwnam('link-shared')
    uid, gid = user.pw_uid, user.pw_gid
    os.umask(0o077)
    # /run is too small for the diagnostics writer's 512 MiB free-space reserve.
    with tempfile.TemporaryDirectory(prefix='link-admin-023-', dir='/var/tmp') as tmp:
        root = Path(tmp)
        os.chown(root, 0, gid)
        root.chmod(0o750)
        registry, data = root / 'credentials', root / 'data'
        registry.mkdir()
        os.chown(registry, 0, gid)
        registry.chmod(0o750)
        data.mkdir()
        os.chown(data, uid, gid)
        api = registry / 'dummy.key'
        for path in [api, registry / 'alias.key', registry / 'readers.json']:
            path.write_text('[]' if path.suffix == '.json' else secrets.token_hex(32))
            os.chown(path, 0, gid)
            path.chmod(0o640)
        local = root / 'link-server'
        shutil.copyfile(candidate, local)
        local.chmod(0o755)
        require(sha(local) == sha(candidate), 'binary copy')
        baseline, clone = root / 'baseline.db', data / 'copy.db'
        snapshot(LIVE, baseline)
        snapshot(baseline, clone)
        os.chown(clone, uid, gid)
        base = dict(LINK_MODE='shared-pc', LINK_GAME_START='1', LINK_BIND='127.0.0.1',
                    LINK_PORT=str(APP_PORT), LINK_SERVER_DB=str(clone), LINK_API_KEY_FILE=str(api),
                    LINK_ACCOUNT_URL='https://127.0.0.1:1/v2/accounts/info', LINK_TRUST_PROXY='1')
        enabled = dict(LINK_ADMIN_MODE='seoul-login', LINK_ADMIN_PORT=str(ADMIN_PORT),
                       LINK_ADMIN_READERS=str(registry / 'readers.json'),
                       LINK_ADMIN_ALIAS_KEY_FILE=str(registry / 'alias.key'))
        for binary, options in [(PREVIOUS, {}), (local, enabled), (local, {}), (PREVIOUS, {})]:
            with subprocess.Popen([binary], env=base | options, cwd=data, user=uid, group=gid,
                                  extra_groups=[], stdout=subprocess.DEVNULL) as child:
                try:
                    ready(child)
                    if options:
                        probe_registry(registry, gid, api)
                        with reader(Path(str(clone) + '.admin-access')) as log:
                            require(log.execute('SELECT count(DISTINCT actor) FROM access_log').fetchone()[0] == 2,
                                    'access audit')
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
        print('PASS v7 -> seoul-login -> disabled -> v7 with the latest clone')


if __name__ == '__main__':
    rehearse(HERE / 'link-server')
