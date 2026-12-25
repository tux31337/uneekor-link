#!/usr/bin/python3 -I
"""Root-only reader registry. No Link service or browser can enroll a user."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import syslog
import tempfile
import time
import uuid

DIRECTORY = Path('/etc/link-admin-read')
NAME = re.compile(r'[a-z0-9][a-z0-9._-]{0,47}')
DIGEST = re.compile(r'[0-9a-f]{64}')


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def check_file(path, gid, mode):
    s = path.lstat()
    require((s.st_uid, s.st_gid, s.st_mode) == (0, gid, mode), 'unexpected registry permissions')


def change(directory, gid, api_key, action, name=None, digest=None):
    require(os.geteuid() == 0, 'server administrator required')
    check_file(directory, gid, stat.S_IFDIR | 0o750)
    path = directory / 'readers.json'
    # The directory inode stays locked across the atomic replacement of the list.
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        check_file(path, gid, stat.S_IFREG | 0o640)
        check_file(directory / 'alias.key', gid, stat.S_IFREG | 0o640)
        reserved = {hashlib.sha256(p.read_bytes().strip().lower()).hexdigest()
                    for p in (directory / 'alias.key', api_key)}
        entries = json.loads(path.read_bytes())
        require(isinstance(entries, list), 'invalid reader list')
        current = {}
        for user in entries:
            require(isinstance(user, dict) and set(user) == {'name', 'scope', 'invite_sha256', 'grant_id', 'expires_ms'}
                    and user['scope'] == 'link-shared' and NAME.fullmatch(user['name'])
                    and user['name'] not in current and DIGEST.fullmatch(user['invite_sha256'])
                    and uuid.UUID(user['grant_id']).version == 4 and type(user['expires_ms']) is int
                    and user['invite_sha256'] not in reserved, 'invalid reader entry')
            current[user['name']] = user
            reserved.add(user['invite_sha256'])
        if action == 'list':
            require(name is None and digest is None, 'list takes no arguments')
            print(*sorted(current), sep='\n')
            return
        require(name and NAME.fullmatch(name), 'use a lowercase reader code')
        require(action in ('invite', 'reset', 'revoke'), 'invalid action')
        require((name in current) == (action != 'invite'), 'reader already exists or is missing')
        if action == 'revoke':
            require(digest is None, 'revoke takes no key')
            del current[name]
        else:
            require(digest and DIGEST.fullmatch(digest) and digest not in reserved,
                    'expected a new SHA-256 fingerprint')
            # A fresh grant also invalidates sessions and passwords for a reused ID.
            current[name] = dict(name=name, scope='link-shared', invite_sha256=digest,
                                 grant_id=str(uuid.uuid4()), expires_ms=int(time.time() * 1000) + 900_000)

        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
            staged = Path(tmp.name)
            try:
                tmp.write((json.dumps(list(current.values()), indent=2) + '\n').encode())
                tmp.flush()
                os.fchown(tmp.fileno(), 0, gid)
                os.fchmod(tmp.fileno(), 0o640)
                os.fsync(tmp.fileno())
                os.replace(staged, path)
                os.fsync(fd)
            finally:
                staged.unlink(missing_ok=True)
    finally:
        os.close(fd)


def main():
    import grp
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('list', 'invite', 'reset', 'revoke'))
    parser.add_argument('name', nargs='?')
    args = parser.parse_args()
    require(os.geteuid() == 0, 'server administrator required')
    digest = None
    if args.action in ('invite', 'reset'):
        digest = sys.stdin.readline(66).strip()
    change(DIRECTORY, grp.getgrnam('link-shared').gr_gid, Path('/etc/link-shared/account.key'),
           args.action, args.name, digest)
    if args.action != 'list':
        syslog.openlog('link-admin-readers', facility=syslog.LOG_AUTHPRIV)
        syslog.syslog(f"uid={os.environ.get('SUDO_UID', '0')} {args.action} {args.name}")
        print('Reader registry updated')


if __name__ == '__main__':
    main()
