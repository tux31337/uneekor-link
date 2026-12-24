"""Package only the disposable admin trial and its local dependencies."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import tarfile
import zipfile

root = Path(__file__).resolve().parents[2]
out = root / "target/release-023-member"
trial = "scripts/account-qr"
ws = f"{trial}/node_modules/ws"
sources = [
    "deploy/Caddyfile", "packages/mobile-client/src/index.ts",
    "scripts/processes.mjs", "scripts/local-tls.mjs", "scripts/smoke-account.mjs",
    "scripts/launcher-test.mjs",
    *(f"{trial}/{module}.mjs" for module in (
        "shared-pc", "controllers", "admin", "admin-account", "admin-browser",
        "admin-phone", "admin-member", "admin-trial", "virtual-pc", "admin-virtual-pc",
    )),
    *(f"{ws}/{file}" for file in ("wrapper.mjs", "index.js", "package.json", "LICENSE")),
    *(f"{ws}/lib/{module}.js" for module in (
        "buffer-util", "constants", "event-target", "extension", "limiter", "permessage-deflate",
        "receiver", "sender", "stream", "subprotocol", "validation", "websocket-server", "websocket",
    )),
]


def package(platform, binary):
    windows = platform == "windows"
    data = {name: (root / name).read_bytes() for name in sources}
    lock = json.loads((root / trial / "package-lock.json").read_bytes())
    if json.loads(data[f"{ws}/package.json"])["version"] != lock["packages"]["node_modules/ws"]["version"]:
        raise ValueError("Check the installed ws version")
    # The local test runner resolves the server relative to scripts/processes.mjs.
    server = "target/debug/link-server" + (".exe" if windows else "")
    data[server] = (out / binary).read_bytes()
    if not data[server].startswith(b"MZ" if windows else b"\x7fELF"):
        raise ValueError("Unexpected server format")
    data["README.md"] = (root / trial / "admin-trial.md").read_bytes()
    data["SHA256SUMS"] = "".join(
        f"{sha256(content).hexdigest()}  {name}\n" for name, content in sorted(data.items())
    ).encode()
    name = f"Uneekor-Link-Admin-023-{platform}-x64"
    archive = out / (name + (".zip" if windows else ".tar.gz"))
    if windows:
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
            for path, content in data.items():
                bundle.writestr(f"{name}/{path}", content)
    else:
        with tarfile.open(archive, "w:gz") as bundle:
            for path, content in data.items():
                entry = tarfile.TarInfo(f"{name}/{path}")
                entry.mode = 0o700 if path == server else 0o600
                entry.size = len(content)
                bundle.addfile(entry, BytesIO(content))
    print(archive.name, sha256(archive.read_bytes()).hexdigest())


if __name__ == "__main__":
    package("linux", "linux/x86_64-unknown-linux-musl/release/link-server")
    package("windows", "windows/release/link-server.exe")
