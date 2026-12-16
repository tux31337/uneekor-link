"""Create a private, single-use set of mock logins for the first PC services."""
import os
from pathlib import Path
import re
from secrets import token_hex
import sys


def create(domain, directory):
    label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    if len(domain) > 253 or not re.fullmatch(rf"(?:{label}\.)+[a-z]{{2,63}}", domain):
        raise SystemExit("Expected a lowercase DNS name without a scheme or port")

    # Never replace the credentials of an existing database on reinstall.
    directory.mkdir(mode=0o700)
    key = token_hex(32)
    lines = [f"LINK_DOMAIN={domain}", f"MOCK_API_KEY={key}"]
    for role in ("PC", "APP", "OTHER"):
        lines.extend([f"MOCK_{role}_TOKEN={token_hex(32)}", f"MOCK_{role}_ID={token_hex(16)}"])
    (directory / "key").write_text(key + "\n", encoding="ascii", newline="\n")
    (directory / "mock.env").write_text("\n".join(lines) + "\n", encoding="ascii", newline="\n")


if __name__ == "__main__":
    os.umask(0o077)
    create(sys.argv[1], Path(sys.argv[2]))
