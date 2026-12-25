"""Build the Seoul rehearsal archive from an explicit list, with no credentials or databases."""
import hashlib
from pathlib import Path
import runpy
import sys
import tarfile

base = runpy.run_path(str(Path(__file__).with_name('package-admin.py')))
root = base['root']
development = sys.argv[1:] == ['--web-dev']
web = development or sys.argv[1:] == ['--web']
if sys.argv[1:] and not web:
    raise SystemExit('Expected --web, --web-dev or no arguments')
out = root / ('target/release-023-web' if web else 'target/release-023-login')
binary = out / 'linux/x86_64-unknown-linux-musl/release/link-server'
files = {'link-server': binary}
tools = ('admin_web.py', 'recover_web.py', 'check_web.py', 'admin-web.caddy', '023-web.conf', 'web_proxy.py', 'switch-web.sh') if web else (
    '023-admin.conf', 'upgrade-023-admin.sh')
if development:
    tools += ('023-development.conf', 'upgrade-web-development.sh')
for name in ('admin_readers.py', 'check_admin.py', *tools):
    files[name] = root / 'deploy/shared' / name
for path in [*base['sources'], 'scripts/sign-agent-catalog.mjs', 'scripts/account-qr/admin-seoul.mjs']:
    if path.startswith('scripts/account-qr/') and not path.startswith(base['ws'] + '/') and path not in (
            'scripts/account-qr/shared-pc.mjs', 'scripts/account-qr/admin-seoul.mjs'):
        continue
    files['smoke/' + path] = root / path
for path in ('scripts/account-qr/admin-web.mjs', 'deploy/shared/admin_web.py', 'deploy/shared/recover_web.py', 'deploy/shared/admin-web.caddy'):
    files['smoke/' + path] = root / path

archive = out / ('seoul-023-development.tar.gz' if development else 'seoul-023.tar.gz')
with tarfile.open(archive, 'w:gz') as bundle:
    for name, source in files.items():
        info = bundle.gettarinfo(str(source), name)
        if not info.isfile():
            raise ValueError(name)
        info.mode = 0o755 if name == 'link-server' else 0o644
        with source.open('rb') as stream:
            bundle.addfile(info, stream)
for path in [binary, archive]:
    print(path.name, hashlib.sha256(path.read_bytes()).hexdigest())
