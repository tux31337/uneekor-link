"""Back up the active Seoul Link DEV deployment as root. No DB contents leave the host."""
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile

MAIN = Path("/var/lib/link-shared/account-pc.sqlite3")
PROXY = Path("/etc/link-personal/Caddyfile")
UNITS = Path("/etc/systemd/system")


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def check_host():
    require(os.geteuid() == 0 and "ap-northeast-2" in Path("/run/cloud-init/instance-data.json").read_text(),
            "wrong user or region")
    require(MAIN.is_file() and "        handle_path /shared/* {" in PROXY.read_text(), "not the Link DEV host")
    os.umask(0o077)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def counts(db):
    require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "integrity")
    require(not db.execute("PRAGMA foreign_key_check").fetchall(), "foreign keys")
    return {name: db.execute('SELECT count(*) FROM "' + name.replace('"', '""') + '"').fetchone()[0]
            for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def snapshot(folder, sources):
    folder.mkdir(mode=0o700)
    meta = {}
    for path in sources:
        info = path.stat()
        dest = folder / path.name
        source = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
        db = sqlite3.connect(dest)
        try:
            source.execute("BEGIN")
            before = counts(source)
            source.backup(db)
            source.rollback()
            require(counts(db) == before, "backup differs")
        finally:
            source.close()
            db.close()
        copy = sqlite3.connect(dest.as_uri() + "?immutable=1", uri=True)
        restored = sqlite3.connect(":memory:")
        try:
            copy.backup(restored)
            require(counts(restored) == before, "restore differs")
        finally:
            copy.close()
            restored.close()
        meta[str(path)] = dict(uid=info.st_uid, gid=info.st_gid, mode=info.st_mode & 0o777,
                               tables=before, sha256=digest(dest))
    (folder / "meta.json").write_text(json.dumps(meta, indent=2))
    print(folder.name, "SQLite restore checks", len(meta), flush=True)


def shared():
    return [Path(str(MAIN) + suffix) for suffix in ("", ".admin-access", ".admin-web", ".seoul-diagnostics")]


def backup():
    check_host()
    root = Path(tempfile.mkdtemp(prefix="link-dev-", dir="/root"))
    print(root, flush=True)
    files = [PROXY, Path("/etc/link-admin-read"), Path("/etc/link-shared"),
             Path("/usr/local/lib/link-shared/dev-2d0327a"), MAIN.parent / "dev-packages"]
    for name in ("link-shared", "link-proxy"):
        files.extend([UNITS / (name + ".service"), UNITS / (name + ".service.d")])
        pid = int(subprocess.check_output(["systemctl", "show", name, "--value", "-p", "MainPID"]))
        require(pid, "required service inactive")
        running = Path(f"/proc/{pid}/exe")
        binary = running.resolve(strict=True)
        require(digest(binary) == digest(running), "running image mismatch")
        files.append(binary)
    manifest = {}
    for src in files:
        require(src.is_file() or src.is_dir(), "missing configuration")
        for f in sorted(src.rglob("*")) if src.is_dir() else [src]:
            if f.is_dir() or str(f) in manifest:
                continue
            require(f.is_file() and not f.is_symlink(), "unexpected configuration entry")
            out = root / "before" / f.relative_to("/")
            out.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["cp", "-a", "--", str(f), str(out)], check=True)
            info = f.stat()
            require((info.st_mode, info.st_uid, info.st_gid, digest(f)) ==
                    (out.stat().st_mode, out.stat().st_uid, out.stat().st_gid, digest(out)), "copy differs")
            manifest[str(f)] = digest(out)
    (root / "files.json").write_text(json.dumps(manifest, indent=2))
    print("files checked", len(manifest), flush=True)
    snapshot(root / "online", shared())
    print("verified", root)


if __name__ == "__main__":
    backup()
