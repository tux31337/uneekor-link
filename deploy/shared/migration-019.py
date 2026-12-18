"""Check the Seoul shared database without exporting any row values."""
from contextlib import closing
from http.client import HTTPConnection
from pathlib import Path
import os
import secrets
import selectors
import sqlite3
import subprocess
import sys
import tempfile


LIVE = Path('/var/lib/link-shared/account-pc.sqlite3')
OLD = Path('/usr/local/lib/link-shared/link-server-account')
NEW = Path(__file__).resolve().parent / 'link-server'
TABLES = {
    'pc_installations': 'token_hash,device_id,owner_hint',
    'devices': 'id,owner,is_launcher',
    'registrations': 'device_id,name,token_hash',
    'controllers': 'owner,token_hash',
    'members': 'id,device_id,account,hint,approved',
    'commands': 'id,device_id,data,granted_ms',
    'request_keys': 'owner,key,command_id',
}


def require(ok, check):
    if not ok:
        raise RuntimeError(check)


def reader(path):
    return closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True))


def integrity(db):
    require(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)], 'integrity')
    require(not db.execute('PRAGMA foreign_key_check').fetchall(), 'foreign keys')


def snapshot(source, target):
    require(not target.exists(), 'new backup path required')
    with reader(source) as live, closing(sqlite3.connect(target)) as copy:
        live.backup(copy)
        integrity(copy)
        active = copy.execute("""SELECT count(*) FROM commands WHERE json_extract(data,'$.state')
                                 IN ('accepted','delivered','running')""").fetchone()[0]
        require(not active, 'wait for in-flight commands')
        print('SQLite backup verified, active commands 0')


def compare(before, after, migrated, exact=True):
    with reader(before) as old, reader(after) as db:
        db.execute('BEGIN')
        integrity(old)
        integrity(db)
        counts = {}
        for table, cols in TABLES.items():
            target = 'shared_installations' if migrated and table == 'pc_installations' else table
            if table == 'devices' and exact:
                cols += ',last_seen_ms'
            rows = set(old.execute(f'SELECT {cols} FROM {table}'))
            actual = set(db.execute(f'SELECT {cols} FROM {target}'))
            require(rows == actual if exact else rows <= actual, 'compare ' + table)
            counts[table] = len(rows)
        if migrated:
            owners = set(old.execute('SELECT owner FROM controllers'))
            current = set(db.execute('SELECT owner FROM controller_accounts'))
            require(owners == current if exact else owners <= current, 'controller accounts')
            if exact:
                require(not db.execute('SELECT 1 FROM shared_installations WHERE setup_key OR was_unlinked').fetchone(),
                        'legacy flags')
        print('Compared registrations, owners, grants, credentials and history', counts)


def launch(binary, database, fail=None, basic=False, *, game_start=False):
    # Never give the clone production credentials, listeners or a routable network.
    env = dict(LINK_MODE='shared-pc', LINK_BIND='127.0.0.1', LINK_PORT='0',
               LINK_SERVER_DB=str(database), LINK_API_KEY_FILE=str(database.parent / 'dummy.key'),
               LINK_ACCOUNT_URL='https://127.0.0.1:1/accounts/info', LINK_TRUST_PROXY='1')
    if basic:
        env['LINK_WINDOW_CONTROLS_ONLY'] = '1'
    if game_start:
        env['LINK_GAME_START'] = '1'
    with subprocess.Popen([binary], cwd=database.parent, env=env, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True) as child:
        try:
            if fail:
                _, error = child.communicate(timeout=8)
                require(child.returncode != 0 and fail in error, 'expected safe refusal')
                return
            with selectors.DefaultSelector() as selector:
                selector.register(child.stdout, selectors.EVENT_READ)
                require(selector.select(8), 'clone start timeout')
                line = child.stdout.readline().strip()
            require(line.startswith('Link server listening on http://127.0.0.1:'), 'clone startup')
            conn = HTTPConnection('127.0.0.1', int(line.rsplit(':', 1)[1]), timeout=3)
            conn.request('GET', '/healthz')
            require(conn.getresponse().status == 204, 'clone health')
            conn.close()
        finally:
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=5)


def rehearse(backup):
    require(os.readlink('/proc/self/ns/net') != os.readlink('/proc/1/ns/net'), 'private network required')
    subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    require(os.listdir('/sys/class/net') == ['lo'] or
            subprocess.check_output(['ip', '-o', 'link']).count(b'\n') == 1, 'loopback only')
    with tempfile.TemporaryDirectory(dir='/run', prefix='link-rehearsal-') as directory:
        root = Path(directory)
        (root / 'dummy.key').write_text(secrets.token_hex(32))
        broken = root / 'orphan.db'
        snapshot(backup, broken)
        with closing(sqlite3.connect(broken)) as db:
            db.execute("INSERT INTO devices(id,owner,is_launcher) VALUES ('fixture','missing-owner',1)")
            db.commit()
        launch(NEW, broken, fail='missing controller account')
        with reader(broken) as db:
            tables = {t for t, in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            require('pc_installations' in tables and 'shared_installations' not in tables
                    and 'controller_accounts' not in tables, 'migration rollback')
        print('Forced migration failure rolled back')
        restored = root / 'restored.db'
        snapshot(backup, restored)
        launch(OLD, restored, basic=True)
        compare(backup, restored, False)
        launch(NEW, restored)
        compare(backup, restored, True)
        # Check the compatibility barrier on another disposable copy.
        downgrade = root / 'old-open.db'
        snapshot(restored, downgrade)
        launch(OLD, downgrade, fail='shared-pc mode requires a separate database', basic=True)
        recovered = root / 'recovery.db'
        snapshot(restored, recovered)
        launch(NEW, recovered, basic=True)
        launch(NEW, recovered)
        compare(backup, recovered, True)
        with reader(restored) as a, reader(recovered) as b:
            for table in ('controllers', 'controller_accounts', 'shared_installations'):
                require(set(a.execute('SELECT * FROM ' + table)) == set(b.execute('SELECT * FROM ' + table)),
                        'restore generated registration IDs')
        print('PASS 017 restore, 019 migration, old binary rejection, 019 v4 recovery and full reopen')


if __name__ == '__main__':
    os.umask(0o077)
    action, path = sys.argv[1:]
    path = Path(path).resolve()
    require(path.parent.parent == Path('/root') and path.parent.name.startswith('link-shared-before-019-'),
            'protected backup required')
    if action == 'backup':
        snapshot(LIVE, path)
    elif action == 'test':
        rehearse(path)
    elif action == 'verify':
        compare(path, LIVE, True, exact=False)
    elif action == 'legacy':
        compare(path, LIVE, False)
    else:
        raise SystemExit(2)
