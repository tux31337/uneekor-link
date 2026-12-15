"""Read one marker on the test host. Only the controlling SSH session gets a result."""

import os
import secrets
import socket
import sys
import time


def observe(host, port, seconds, browser=False):
    nonce = secrets.token_hex(32)
    marker = f"HEAD /{nonce} HTTP/1.0\r\n\r\n".encode("ascii")
    deadline = time.monotonic() + seconds
    with socket.socket() as listener:
        listener.bind((host, port))
        if port == 80 and os.geteuid() == 0:
            import pwd
            user = pwd.getpwnam("nobody")
            os.setgroups([])
            os.setgid(user.pw_gid)
            os.setuid(user.pw_uid)
        listener.listen(4)
        print("READY", listener.getsockname()[1], nonce, flush=True)
        while (remaining := deadline - time.monotonic()) > 0:
            listener.settimeout(remaining)
            try:
                conn, peer = listener.accept()
            except TimeoutError:
                break
            with conn:
                # One stalled or unrelated connection must not extend the overall window.
                end = min(deadline, time.monotonic() + 1)
                data = b""
                try:
                    while (left := end - time.monotonic()) > 0:
                        conn.settimeout(left)
                        chunk = conn.recv(1024 if browser else len(marker) + 1 - len(data))
                        if not chunk:
                            if not browser and secrets.compare_digest(data, marker):
                                # Tie the peer reported over SSH to a reply read back over USB.
                                receipt = secrets.token_hex(32)
                                conn.sendall(("HTTP/1.0 204 No Content\r\nX-Link-Receipt: "
                                              + receipt + "\r\n\r\n").encode("ascii"))
                                return peer[0] + " " + receipt
                            break
                        data += chunk
                        if browser:
                            if b"\r\n\r\n" in data:
                                expected = f"GET /{nonce} HTTP/1.1\r\n".encode("ascii")
                                if not data.startswith(expected):
                                    break
                                code = str(100000 + secrets.randbelow(900000))
                                page = ('<!doctype html><meta charset="utf-8"><meta name="viewport" '
                                        'content="width=device-width"><h2>Uneekor Link</h2>'
                                        '<p>PC 화면에 다음 번호를 입력하세요.</p>'
                                        f'<h1>{code}</h1><p>그다음 PC에 표시되는 새 QR을 스캔하세요.</p>')
                                conn.sendall(b"HTTP/1.0 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n"
                                             b"Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n"
                                             b"Content-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\n\r\n"
                                             + page.encode())
                                return peer[0] + " " + code
                            if len(data) >= 8192:
                                break
                            continue
                        if len(data) > len(marker):
                            break
                except OSError:
                    continue
    return "TIMEOUT"


if __name__ == "__main__":
    if sys.argv[1:] == ["--test"]:
        print(observe("127.0.0.1", 0, 2))
    elif sys.argv[1:] == ["--test-browser"]:
        print(observe("127.0.0.1", 0, 3, browser=True))
    elif sys.argv[1:] == ["--compare"]:
        print(observe("0.0.0.0", 80, 15))
    elif sys.argv[1:] == ["--browser"]:
        print(observe("0.0.0.0", 80, 15, browser=True))
    else:
        sys.exit(1)
