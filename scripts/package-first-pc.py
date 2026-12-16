"""Build the isolated Linux server and package only its deployment files."""
import gzip
import hashlib
from pathlib import Path
import subprocess
import tarfile

root = Path(__file__).resolve().parents[1]
config = root / "deploy/first-pc"
target = root / "target/first-pc-server"
platform = "x86_64-unknown-linux-musl"
package = root / "target/link-first-pc-linux-amd64.tar.gz"


def build():
    subprocess.run([
        "cargo", "zigbuild", "--locked", "--release", "-p", "link-server",
        "--target", platform, "--target-dir", target,
    ], cwd=root, check=True)
    server = target / platform / "release/link-server"
    checksum, name = (config / "caddy.sha512").read_text(encoding="ascii").split()
    download = target / name
    if not download.exists():
        version = name.split("_")[1]
        subprocess.run([
            "curl", "-L", "--fail", "--remove-on-error", "--proto", "=https", "--proto-redir", "=https",
            "--retry", "3", f"https://github.com/caddyserver/caddy/releases/download/v{version}/{name}",
            "-o", download,
        ], check=True)
    if hashlib.sha512(download.read_bytes()).hexdigest() != checksum:
        raise SystemExit("Caddy SHA512 mismatch")

    # Windows archive defaults can mark unit files world-writable on Linux.
    files = [server, download, config / "caddy.sha512", config / "Caddyfile", config / "install.sh",
             config / "make-mock.py", config / "link-first-pc-proxy.service", config / "link-first-pc.service"]
    with gzip.GzipFile(package, "wb", mtime=0) as stream, tarfile.open(fileobj=stream, mode="w") as archive:
        for path in files:
            info = tarfile.TarInfo(path.name)
            info.size = path.stat().st_size
            info.mode = 0o755 if path.name in ("link-server", "install.sh") else 0o644
            with path.open("rb") as source:
                archive.addfile(info, source)
    print(hashlib.sha256(package.read_bytes()).hexdigest(), package)


if __name__ == "__main__":
    build()
