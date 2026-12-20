"""Offline migration. Run on a stopped snapshot in a private directory, never via HTTP."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import time
import uuid

SCHEMA = """
CREATE TABLE meta (first_id TEXT PRIMARY KEY, key_hash TEXT NOT NULL, policy_version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE admins (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK(role IN ('viewer','admin','super')),
    version INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
    designated INTEGER NOT NULL DEFAULT 0, salt BLOB, verifier BLOB,
    failures INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0,
    factor BLOB, last_step INTEGER NOT NULL DEFAULT -1, last_login INTEGER,
    invite TEXT UNIQUE, expires INTEGER, session TEXT UNIQUE, until_ms INTEGER
);
CREATE TABLE challenges (
    id TEXT PRIMARY KEY, admin TEXT UNIQUE NOT NULL REFERENCES admins(id),
    source TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL,
    factor BLOB, salt BLOB, verifier BLOB
);
CREATE TABLE recovery (admin TEXT NOT NULL REFERENCES admins(id), digest TEXT PRIMARY KEY);
CREATE TABLE networks (address TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
CREATE TABLE changes (id TEXT PRIMARY KEY, actor TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE audit (
    at_ms INTEGER NOT NULL, actor TEXT, action TEXT NOT NULL, target TEXT,
    status INTEGER NOT NULL, reason TEXT, request_id TEXT NOT NULL
);
CREATE INDEX audit_time ON audit(at_ms);
"""


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def migrate(source, registry, config, first_id, destination):
    settings = json.loads(config.read_bytes())
    key = Path(settings['key_file']).read_text().strip()
    require(re.fullmatch('[0-9a-f]{64}', key), 'invalid key')
    key_hash = hashlib.sha256(key.encode()).hexdigest()
    if destination.exists():
        with sqlite3.connect(destination.resolve().as_uri() + '?mode=ro', uri=True) as db:
            require(db.execute('SELECT first_id,key_hash FROM meta').fetchall() == [(first_id, key_hash)],
                    'different migration')
        return
    grants = json.loads(registry.read_bytes())
    require(isinstance(grants, list) and grants, 'empty registry')
    staging = destination.with_suffix(destination.suffix + '.partial')
    staging.touch(mode=0o600, exist_ok=False)
    db = sqlite3.connect(staging)
    old = sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True)
    try:
        db.executescript(SCHEMA)
        db.execute('INSERT INTO meta(first_id,key_hash) VALUES(?,?)', (first_id, key_hash))
        db.executemany('INSERT INTO networks VALUES(?,1)', [(a,) for a in settings['addresses']])
        for grant in grants:
            name, gid = grant['name'], grant['grant_id']
            require(grant['scope'] == 'link-shared' and re.fullmatch('[a-z0-9][a-z0-9._-]{0,47}', name)
                    and str(uuid.UUID(gid, version=4)) == gid, 'invalid grant')
            row = old.execute('SELECT salt,verifier,failures,blocked_until_ms FROM admin_passwords WHERE grant_id=?',
                              (gid,)).fetchone()
            if row is None:
                continue
            require(len(row[0]) == 16 and len(row[1]) == 32, 'invalid password record')
            db.execute("""INSERT INTO admins(id,name,role,designated,salt,verifier,failures,blocked)
                          VALUES(?,?,'viewer',?,?,?,?,?)""", (gid, name, gid == first_id, *row))
            db.execute("INSERT INTO audit VALUES(?, 'server', ?, ?, 200, NULL, ?)",
                       (int(time.time()*1000), 'designate' if gid == first_id else 'import', name, str(uuid.uuid4())))
        require(db.execute('SELECT count(*) FROM admins WHERE designated=1').fetchone()[0] == 1,
                'designated grant must be current and enrolled')
        db.commit()
    finally:
        db.close()
        old.close()
    # Never replace a live database, even if two operators migrate at the same time.
    os.link(staging, destination)
    staging.unlink()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for option in ('source', 'registry', 'config', 'destination'):
        parser.add_argument('--' + option, required=True, type=Path)
    parser.add_argument('--first-id', required=True)
    migrate(**vars(parser.parse_args()))
