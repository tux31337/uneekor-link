"""Validate a 019 backup against the v7 candidate without exporting records."""
import os
from pathlib import Path
import runpy
import secrets
import subprocess
import sys
import tempfile

base = runpy.run_path(str(Path(__file__).with_name('migration-019.py')))
reader, require = base['reader'], base['require']


def compare(before, after, exact):
    fields = {
        'shared_installations': '*',
        'devices': '*' if exact else 'id,owner,is_launcher',
        'registrations': '*',
        'controller_accounts': '*' if exact else 'owner',
        'controllers': '*' if exact else 'id,owner,token_hash',
        'members': '*',
        'commands': '*',
        'request_keys': '*',
    }
    with reader(before) as original, reader(after) as current:
        current.execute('BEGIN')
        base['integrity'](current)
        counts = {}
        for table, columns in fields.items():
            query = f'SELECT {columns} FROM {table}'
            rows = set(original.execute(query))
            kept = set(current.execute(query))
            require(rows == kept if exact else rows <= kept, 'changed rows in ' + table)
            counts[table] = len(rows)
        print('Verified 019 registrations and history', counts)


def check_copy(backup):
    require(os.readlink('/proc/self/ns/net') != os.readlink('/proc/1/ns/net'), 'isolated network required')
    subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True)
    require(subprocess.check_output(['ip', '-o', 'link']).count(b'\n') == 1, 'loopback only')
    with tempfile.TemporaryDirectory(dir='/run', prefix='link-v7-') as scratch:
        copy = Path(scratch, 'clone.db')
        Path(scratch, 'dummy.key').write_text(secrets.token_hex(32))
        base['snapshot'](backup, copy)
        # Rehearse both activation and disabling games without rolling back data.
        for binary, games in ((base['OLD'], False), (base['NEW'], True), (base['NEW'], False)):
            base['launch'](binary, copy, game_start=games)
            compare(backup, copy, True)


if __name__ == '__main__':
    os.umask(0o077)
    action, path = sys.argv[1:]
    path = Path(path).resolve()
    require(path.parent.parent == Path('/root') and path.parent.name.startswith('link-shared-before-019-v7-'),
            'expected a protected backup')
    if action == 'compare-copy':
        check_copy(path)
    elif action == 'verify':
        compare(path, base['LIVE'], False)
    else:
        raise SystemExit(2)
