"""Offline last-super recovery, after identity verification. Accept a digest, never a password."""
import os
import re
import sqlite3
import subprocess
import sys
import time
import uuid
from pathlib import Path

from admin_web import require


def recover(path, admin_id, digest):
    require(re.fullmatch('[0-9a-f]{64}', digest), 'expected a fresh SHA-256 fingerprint')
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=rw', uri=True)
    try:
        db.execute('BEGIN IMMEDIATE')
        rows = db.execute("SELECT id,name FROM admins WHERE role='super' AND enabled=1").fetchall()
        require(len(rows) == 1 and rows[0][0] == admin_id, 'only the verified last super can recover')
        now = int(time.time()*1000)
        db.execute('DELETE FROM challenges WHERE admin=?', (admin_id,))
        db.execute('DELETE FROM recovery WHERE admin=?', (admin_id,))
        db.execute("""UPDATE admins SET session=NULL,until_ms=NULL,factor=NULL,verifier=NULL,salt=NULL,
            blocked=0,failures=0,version=version+1,designated=1,invite=?,expires=?
            WHERE id=?""", (digest, now+900_000, admin_id))
        db.execute("INSERT INTO audit VALUES(?, 'server', 'recover_super', ?, 200, 'lost_access', ?)",
                   (now, rows[0][1], str(uuid.uuid4())))
        db.commit()
    finally:
        db.close()


if __name__ == '__main__':
    require(os.geteuid() == 0 and len(sys.argv) == 2, 'server administrator and verified ID required')
    require(subprocess.check_output(['systemctl','show','link-shared','-p','ActiveState','--value']).strip()
            == b'inactive', 'close web and stop link-shared first')
    recover(Path('/var/lib/link-shared/account-pc.sqlite3.admin-web'), sys.argv[1], sys.stdin.readline().strip())
