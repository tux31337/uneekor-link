"""Build a credential-free trial kit from an explicit list of files."""
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile, ZIP_DEFLATED

here = Path(__file__).resolve().parent
repo = here.parents[1]
build = repo / "target/shared-014"
origin = (build / "origin.txt").read_text(encoding="ascii").strip()
url = urlsplit(origin)
if url.scheme != "https" or not url.hostname or origin != f"https://{url.hostname}" or url.hostname in ("localhost", "127.0.0.1"):
    raise ValueError("Supply the trusted public HTTPS origin")

files = {"origin.txt": (origin + "\n").encode("ascii")}
for filename in ("Start-Shared.ps1", "Protect-PC.ps1", "probe.mjs"):
    files[filename] = (here / filename).read_bytes()
for filename in ("Serilog.dll", "UneekorLinkAgent.deps.json", "UneekorLinkAgent.dll",
                 "UneekorLinkAgent.exe", "UneekorLinkAgent.runtimeconfig.json"):
    files["agent/" + filename] = (build / "agent" / filename).read_bytes()
for filename in ("src/index.ts", "package.json", "tsconfig.json"):
    files["sdk/" + filename] = (repo / "packages/mobile-client" / filename).read_bytes()
adapter = (here / "connect.ts").read_text(encoding="utf8")
files["connect.ts"] = adapter.replace("../../packages/mobile-client", "./sdk").replace("@@ORIGIN@@", origin).encode()
guide = (repo / "docs/integration/shared-trial.md").read_text(encoding="utf8")
endpoints = f"**HTTPS** `{origin}/shared`  \n**WSS** `{origin.replace('https:', 'wss:')}/shared/v1/app/events`"
files["README.md"] = guide.replace("\n\n", "\n\n" + endpoints + "\n\n", 1).encode()
files["SHA256SUMS.txt"] = "".join(f"{sha256(data).hexdigest()}  {name}\n" for name, data in sorted(files.items())).encode()

kit = build / "Uneekor-Link-Shared"
archive = build / (kit.name + ".zip")
with ZipFile(archive, "w", compression=ZIP_DEFLATED) as package:
    for name, data in files.items():
        path = kit / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        package.writestr(name, data)
with ZipFile(archive) as package:
    assert package.testzip() is None and set(package.namelist()) == set(files)
print(archive.name, len(files), "files", sha256(archive.read_bytes()).hexdigest())
